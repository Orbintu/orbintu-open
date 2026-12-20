import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { NotFoundError } from "../src/errors.js";
import { createDb, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import type { UserRow, WorkspaceRow } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let user: UserRow;
let workspace: WorkspaceRow;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  const seeded = await seedWorkspace(dbHandle.db);
  user = seeded.user;
  workspace = seeded.workspace;
});

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

function baseInput(overrides: Partial<Parameters<Repositories["externalSkills"]["create"]>[0]> = {}) {
  return {
    workspaceId: workspace.id,
    externalProvider: "NVIDIA_NIM",
    externalId: "skill-123",
    version: "1.0.0",
    source: "https://example.test/skills/123",
    contentHash: "abc123",
    normalizedPurpose: "Diagnose a failing build",
    ...overrides,
  };
}

describe("ExternalSkillRepository — governed external Skill pipeline (PLATFORM-08 prep)", () => {
  it("creates a real candidate in the real default states: PROPOSED / UNTESTED / UNREVIEWED", async () => {
    const record = await repos.externalSkills.create(baseInput());
    expect(record.approvalState).toBe("PROPOSED");
    expect(record.qualityState).toBe("UNTESTED");
    expect(record.securityState).toBe("UNREVIEWED");
  });

  it("the same (provider, externalId, version) cannot be proposed twice in the same workspace", async () => {
    await repos.externalSkills.create(baseInput());
    await expect(repos.externalSkills.create(baseInput())).rejects.toThrow();
  });

  it("a different version of the same external Skill is a real, distinct candidate", async () => {
    await repos.externalSkills.create(baseInput({ version: "1.0.0" }));
    await repos.externalSkills.create(baseInput({ version: "1.1.0" }));
    expect(await repos.externalSkills.listByWorkspace(workspace.id)).toHaveLength(2);
  });

  it("listApproved returns only real candidates meeting all three real gate conditions", async () => {
    const notReady = await repos.externalSkills.create(baseInput({ externalId: "not-ready" }));
    const ready = await repos.externalSkills.create(baseInput({ externalId: "ready" }));
    await repos.externalSkills.updateReview(ready.id, { approvalState: "APPROVED", securityState: "REVIEWED_PASS", qualityState: "VERIFIED" });
    await repos.externalSkills.updateReview(notReady.id, { approvalState: "APPROVED", securityState: "REVIEWED_PASS", qualityState: "SCENARIO_TESTED" }); // quality not VERIFIED

    const approved = await repos.externalSkills.listApproved(workspace.id);
    expect(approved.map((r) => r.id)).toEqual([ready.id]);
  });

  it("updateReview on a nonexistent id throws NotFoundError, never a silent no-op", async () => {
    await expect(repos.externalSkills.updateReview("00000000-0000-0000-0000-000000000000", { securityState: "REVIEWED_PASS" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("setPromotedSkillId records the real promoted Skill row once promotion happens", async () => {
    const record = await repos.externalSkills.create(baseInput());
    const skill = await repos.skills.create({ workspaceId: workspace.id, name: "Promoted skill", description: "d" });
    const updated = await repos.externalSkills.setPromotedSkillId(record.id, skill.id);
    expect(updated.promotedSkillId).toBe(skill.id);
  });

  it("tenant isolation: listByWorkspace/listApproved never return another workspace's candidates", async () => {
    const { workspace: otherWorkspace } = await seedWorkspace(dbHandle.db);
    const mine = await repos.externalSkills.create(baseInput());
    const theirs = await repos.externalSkills.create(baseInput({ workspaceId: otherWorkspace.id }));
    await repos.externalSkills.updateReview(mine.id, { approvalState: "APPROVED", securityState: "REVIEWED_PASS", qualityState: "VERIFIED" });
    await repos.externalSkills.updateReview(theirs.id, { approvalState: "APPROVED", securityState: "REVIEWED_PASS", qualityState: "VERIFIED" });

    expect((await repos.externalSkills.listByWorkspace(workspace.id)).map((r) => r.id)).toEqual([mine.id]);
    expect((await repos.externalSkills.listApproved(otherWorkspace.id)).map((r) => r.id)).toEqual([theirs.id]);
  });
});
