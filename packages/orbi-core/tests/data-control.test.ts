import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { deleteAccountWithImpactReport, deleteNeedWithImpactReport, exportWorkspaceData, rejectLearningCandidate } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  const seeded = await seedWorkspace(dbHandle.sql);
  workspaceId = seeded.workspaceId;
  userId = seeded.userId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

describe("deleteNeedWithImpactReport — PR50 user data control", () => {
  it("reports real cascade-deleted counts and retained Evidence, and actually deletes the Need", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Renew passport before travel", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Passport must be valid", status: "UNSATISFIED" });
    await repos.evidence.create({
      workspaceId,
      type: "DIRECTLY_OBSERVED",
      proposition: "Passport expiry date",
      content: "Expiry: 2030-01-01",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      observedAt: new Date().toISOString(),
      links: [{ subjectType: "REQUIREMENT", subjectId: requirement.id }],
    });
    await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "Wake in a minute", wakeAt: new Date(Date.now() + 60_000) });

    const report = await deleteNeedWithImpactReport(repos, need.id);

    expect(report.needId).toBe(need.id);
    expect(report.cascadeDeleted.requirements).toBe(1);
    expect(report.cascadeDeleted.waitConditions).toBe(1);
    expect(report.retained.evidenceCount).toBe(1);

    expect(await repos.needs.getById(need.id)).toBeNull();
    expect(await repos.requirements.getById(requirement.id)).toBeNull();
    const remainingEvidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
    expect(remainingEvidence).toHaveLength(1);
  });

  it("throws NotFoundError for a Need that does not exist, without touching anything", async () => {
    await expect(deleteNeedWithImpactReport(repos, "00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("exportWorkspaceData — PR50 user data control", () => {
  it("aggregates every real workspace-scoped collection, with Needs expanded to full detail", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Ship the release notes", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Release notes must be published", status: "UNSATISFIED" });
    await repos.evidence.create({
      workspaceId,
      type: "DIRECTLY_OBSERVED",
      proposition: "Draft published",
      content: "Draft is live at /release-notes",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      observedAt: new Date().toISOString(),
      links: [{ subjectType: "REQUIREMENT", subjectId: requirement.id }],
    });
    await repos.goals.create({ workspaceId, title: "Ship v1" });
    await repos.skills.create({ workspaceId, name: "Technical writing", description: "Writing clear release notes" });

    const exported = await exportWorkspaceData(repos, workspaceId);

    expect(exported.workspaceId).toBe(workspaceId);
    expect(exported.needs).toHaveLength(1);
    expect(exported.needs[0]!.requirements).toHaveLength(1);
    expect(exported.needs[0]!.requirements[0]!.evidence).toHaveLength(1);
    expect(exported.goals.map((g) => g.title)).toContain("Ship v1");
    expect(exported.skills.map((s) => s.name)).toContain("Technical writing");
  });

  it("never leaks another workspace's data into this export", async () => {
    await repos.needs.create({ workspaceId, title: "This workspace's Need", status: "UNDERSTANDING" });
    const other = await seedWorkspace(dbHandle.sql);
    await repos.needs.create({ workspaceId: other.workspaceId, title: "Other workspace's Need", status: "UNDERSTANDING" });

    const exported = await exportWorkspaceData(repos, workspaceId);
    expect(exported.needs.map((n) => n.title)).toEqual(["This workspace's Need"]);
  });
});

describe("rejectLearningCandidate — PR50 user data control", () => {
  it("moves a candidate to the real, terminal REJECTED status without deleting the row", async () => {
    const candidate = await repos.learningCandidates.create({
      workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: JSON.stringify({ pattern: "test" }),
      scopeLevel: "TASK_NEED",
      sourceRef: "00000000-0000-4000-8000-000000000001",
      sourceStrength: "EXPLICIT_USER_CORRECTION",
      confidence: 0.9,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROPOSED",
    });

    const rejected = await rejectLearningCandidate(repos, candidate.id, candidate.stateVersion);

    expect(rejected.status).toBe("REJECTED");
    const stillThere = await repos.learningCandidates.getById(candidate.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere?.status).toBe("REJECTED");
  });

  it("can reject an already-PROMOTED belief — user correction overrides even accepted inference", async () => {
    const candidate = await repos.learningCandidates.create({
      workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: JSON.stringify({ pattern: "test" }),
      scopeLevel: "TASK_NEED",
      sourceRef: "00000000-0000-4000-8000-000000000001",
      sourceStrength: "REPEATED_VERIFIED_OUTCOME",
      confidence: 0.9,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROMOTED",
    });

    const rejected = await rejectLearningCandidate(repos, candidate.id, candidate.stateVersion);
    expect(rejected.status).toBe("REJECTED");
  });
});

describe("deleteAccountWithImpactReport — PR58 release-gate remediation (right to erasure)", () => {
  it("reports real, accurate cascade counts and genuinely removes the User, its Workspace, and everything real workspace-scoped", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Should vanish with the account", status: "UNDERSTANDING" });
    await repos.goals.create({ workspaceId, title: "Should vanish too" });
    await repos.skills.create({ workspaceId, name: "Should vanish", description: "real" });
    const evidence = await repos.evidence.create({
      workspaceId,
      type: "DIRECTLY_OBSERVED",
      proposition: "Personal content that must go",
      content: "real personal content",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      observedAt: new Date().toISOString(),
      links: [{ subjectType: "NEED", subjectId: need.id }],
    });

    const report = await deleteAccountWithImpactReport(repos, userId);

    expect(report.userId).toBe(userId);
    expect(report.workspacesDeleted).toBe(1);
    expect(report.cascadeDeleted).toMatchObject({ needs: 1, goals: 1, skills: 1 });

    expect(await repos.users.getById(userId)).toBeNull();
    expect(await repos.workspaces.getById(workspaceId)).toBeNull();
    expect(await repos.needs.getById(need.id)).toBeNull();
    // Unlike Need-level deletion, a full account deletion never retains Evidence.
    expect(await repos.evidence.getById(evidence.id)).toBeNull();
  });

  it("throws NotFoundError for a User that does not exist, without deleting anything", async () => {
    await expect(deleteAccountWithImpactReport(repos, "00000000-0000-4000-8000-000000000000")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("never touches another account's Workspace or data", async () => {
    const other = await seedWorkspace(dbHandle.sql);
    await repos.needs.create({ workspaceId: other.workspaceId, title: "Someone else's Need", status: "UNDERSTANDING" });

    await deleteAccountWithImpactReport(repos, userId);

    expect(await repos.workspaces.getById(other.workspaceId)).not.toBeNull();
    expect(await repos.users.getById(other.userId)).not.toBeNull();
  });
});
