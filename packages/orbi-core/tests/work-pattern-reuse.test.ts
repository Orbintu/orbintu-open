import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { WorkPatternSchema } from "@orbintu/domain";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { deriveFromRepeatedVerifiedOutcomes, findApplicableWorkPatterns, isPatternSafeToReuse, submitLearningCandidate } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;

const projectId = "22222222-2222-4222-8222-222222222222";
const otherProjectId = "77777777-7777-4777-8777-777777777777";
const outcomeRef = "33333333-3333-4333-8333-333333333331";

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  workspaceId = (await seedWorkspace(dbHandle.sql)).workspaceId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

async function promoteWorkPattern(overrides: { scopeRef?: string; evidenceRefs?: string[]; freshness?: string } = {}) {
  const scope = { level: "PROJECT" as const, scopeRef: overrides.scopeRef ?? projectId };
  const generic = deriveFromRepeatedVerifiedOutcomes({
    workspaceId,
    targetType: "WORK_PATTERN",
    proposedChange: "placeholder",
    scope,
    outcomeRefs: Array(6).fill(outcomeRef),
    freshness: overrides.freshness,
  });
  if (!generic) throw new Error("unreachable: 6 outcomes should clear the repetition threshold");

  const pattern = WorkPatternSchema.parse({
    trigger: "A build fails due to a logic error",
    typicalWorkSequence: ["Edit the file", "Re-run the build"],
    evidenceRefs: overrides.evidenceRefs ?? [],
    confidence: generic.confidence,
    scope,
  });

  const draft = { ...generic, proposedChange: JSON.stringify(pattern) };
  const result = await submitLearningCandidate({ learningCandidates: repos.learningCandidates }, draft);
  return { result, pattern, scope };
}

describe("findApplicableWorkPatterns — real retrieval + checks", () => {
  it("returns a promoted pattern as safe to reuse when reality is still open and its evidence still resolves", async () => {
    const evidence = await repos.evidence.create({
      workspaceId,
      type: "DIRECTLY_OBSERVED",
      proposition: "Build log",
      content: "syntax error",
      provenance: { source: "SYSTEM", capturedAt: new Date().toISOString() },
      observedAt: new Date().toISOString(),
    });
    const { pattern } = await promoteWorkPattern({ evidenceRefs: [evidence.id] });

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      { workspaceId, scopes: [{ level: "PROJECT", scopeRef: projectId }], currentReality: { requirementStatus: "UNSATISFIED" } },
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.pattern.trigger).toBe(pattern.trigger);
    expect(candidates[0]!.evidenceStillReal).toBe(true);
    expect(isPatternSafeToReuse(candidates[0]!)).toBe(true);
  });

  it("flags a pattern unsafe when its Requirement has already resolved past the trigger", async () => {
    await promoteWorkPattern();

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      { workspaceId, scopes: [{ level: "PROJECT", scopeRef: projectId }], currentReality: { requirementStatus: "VERIFIED" } },
    );

    expect(candidates[0]!.applicability.applicable).toBe(false);
    expect(isPatternSafeToReuse(candidates[0]!)).toBe(false);
  });

  it("flags a pattern unsafe when a referenced Evidence row no longer resolves", async () => {
    await promoteWorkPattern({ evidenceRefs: ["00000000-0000-4000-8000-000000000000"] });

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      { workspaceId, scopes: [{ level: "PROJECT", scopeRef: projectId }], currentReality: {} },
    );

    expect(candidates[0]!.evidenceStillReal).toBe(false);
    expect(isPatternSafeToReuse(candidates[0]!)).toBe(false);
  });

  it("flags a pattern stale when its freshness exceeds maxStaleAgeMs", async () => {
    const oldFreshness = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
    await promoteWorkPattern({ freshness: oldFreshness });

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      { workspaceId, scopes: [{ level: "PROJECT", scopeRef: projectId }], currentReality: {}, maxStaleAgeMs: 90 * 24 * 60 * 60 * 1000 },
    );

    expect(candidates[0]!.isStale).toBe(true);
    expect(isPatternSafeToReuse(candidates[0]!)).toBe(false);
  });

  it("never returns a different scope's pattern — reuse never silently crosses scope", async () => {
    await promoteWorkPattern({ scopeRef: otherProjectId });

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      { workspaceId, scopes: [{ level: "PROJECT", scopeRef: projectId }], currentReality: {} },
    );

    expect(candidates).toHaveLength(0);
  });

  it("checks multiple real scopes in the order supplied", async () => {
    await promoteWorkPattern({ scopeRef: projectId });
    await promoteWorkPattern({ scopeRef: otherProjectId });

    const candidates = await findApplicableWorkPatterns(
      { learningCandidates: repos.learningCandidates, evidence: repos.evidence },
      {
        workspaceId,
        scopes: [
          { level: "PROJECT", scopeRef: projectId },
          { level: "PROJECT", scopeRef: otherProjectId },
        ],
        currentReality: {},
      },
    );

    expect(candidates).toHaveLength(2);
  });
});
