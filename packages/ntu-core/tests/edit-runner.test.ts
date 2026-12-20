import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories, ExecutionGrantRow, RequirementRow, TaskCapsuleRow } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import type { AuthorityScope } from "@orbintu/domain";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { createRepositoryEditCapability, runRepositoryEditNTU } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;
let needId: string;
let requirement: RequirementRow;
let capsule: TaskCapsuleRow;
let root: string;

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
  needId = (await repos.needs.create({ workspaceId, title: "Fix the failing build", status: "EXECUTING" })).id;
  requirement = await repos.requirements.create({ needId, description: "The build must pass", status: "UNSATISFIED" });
  capsule = await repos.taskCapsules.create({ needId, requirementId: requirement.id, owner: "NTU", title: "Fix the syntax error" });

  root = await mkdtemp(path.join(tmpdir(), "orbintu-edit-runner-"));
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
  await rm(root, { recursive: true, force: true });
});

function scope(overrides: Partial<AuthorityScope> = {}): AuthorityScope {
  return {
    needRef: needId,
    requirementRef: requirement.id,
    taskCapsuleRef: capsule.id,
    actionClass: "REPOSITORY_EDIT",
    resourceScope: ["src/index.ts"],
    allowedOperations: ["EDIT_FILE", "CREATE_FILE"],
    prohibitedOperations: [],
    ...overrides,
  };
}

async function issueGrant(overrides: {
  scope?: AuthorityScope;
  reusable?: boolean;
  maxUses?: number | null;
  status?: "ACTIVE" | "REVOKED";
  expiresAt?: Date;
  stateVersionSnapshot?: number;
} = {}): Promise<ExecutionGrantRow> {
  const decisionQueueEntry = await repos.decisionQueue.create({
    needId,
    requirementId: requirement.id,
    summary: "May I edit this file to fix the build?",
    urgency: "NORMAL",
    requiresDecision: true,
    canBeBatched: false,
    status: "PENDING",
  });
  const approvalRequest = await repos.approvalRequests.create({
    decisionQueueEntryId: decisionQueueEntry.id,
    requestedBy: "ORBI",
    needId,
    requirementId: requirement.id,
    taskCapsuleId: capsule.id,
    actionClass: "REPOSITORY_EDIT",
    scope: overrides.scope ?? scope(),
    reason: "Fixing a build failure requires editing this file",
    whatWillHappen: "The file will be edited",
    stateObjectId: capsule.id,
    stateObjectType: "TaskCapsule",
    stateVersionSnapshot: overrides.stateVersionSnapshot ?? capsule.stateVersion,
  });
  const decisionResponse = await repos.decisionResponses.create({
    approvalRequestId: approvalRequest.id,
    decisionQueueEntryId: decisionQueueEntry.id,
    respondedBy: userId,
    kind: "APPROVE",
  });
  return repos.executionGrants.create({
    ownerRef: userId,
    decisionResponseId: decisionResponse.id,
    needId,
    requirementId: requirement.id,
    taskCapsuleId: capsule.id,
    actionClass: "REPOSITORY_EDIT",
    scope: overrides.scope ?? scope(),
    expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    stateObjectId: capsule.id,
    stateObjectType: "TaskCapsule",
    stateVersionSnapshot: overrides.stateVersionSnapshot ?? capsule.stateVersion,
    reusable: overrides.reusable ?? false,
    maxUses: overrides.maxUses ?? null,
    status: overrides.status ?? "ACTIVE",
  });
}

function deps(capability: ReturnType<typeof createRepositoryEditCapability>) {
  return {
    needs: repos.needs,
    taskCapsules: repos.taskCapsules,
    ntuRuns: repos.ntuRuns,
    evidence: repos.evidence,
    executionGrants: repos.executionGrants,
    capability,
  };
}

describe("runRepositoryEditNTU — exact-scope approval", () => {
  it("writes a real file, produces Evidence and rollback metadata, and consumes the grant", async () => {
    const { writeFile } = await import("node:fs/promises");
    await mkdirSrc();
    await writeFile(path.join(root, "src", "index.ts"), "export const x = 1;\n");

    const grant = await issueGrant();
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: ["node"] });

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "export const x = 2;\n" }],
    });

    expect(result.run.status).toBe("COMPLETED");
    expect(result.actions[0]!.status).toBe("APPLIED");
    expect(result.actions[0]!.rollback?.previousContent).toBe("export const x = 1;\n");
    expect(result.evidence).toHaveLength(1);

    const onDisk = await readFile(path.join(root, "src", "index.ts"), "utf-8");
    expect(onDisk).toBe("export const x = 2;\n");

    const consumedGrant = await repos.executionGrants.getById(grant.id);
    expect(consumedGrant?.status).toBe("CONSUMED");
    expect(consumedGrant?.usesConsumed).toBe(1);
  });

  it("never touches the owning Need or Requirement", async () => {
    await mkdirSrc();
    const grant = await issueGrant();
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });

    await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "CREATE_FILE", path: "src/new.ts", content: "export const y = 1;\n" }],
    });

    const freshRequirement = await repos.requirements.getById(requirement.id);
    expect(freshRequirement?.status).toBe("UNSATISFIED");
  });
});

describe("runRepositoryEditNTU — scope mismatch", () => {
  it("denies a write to a resource outside the granted scope, without touching the filesystem", async () => {
    await mkdirSrc();
    const grant = await issueGrant({ scope: scope({ resourceScope: ["src/other.ts"] }) });
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "export const x = 999;\n" }],
    });

    expect(result.run.status).toBe("FAILED");
    expect(result.actions[0]!.status).toBe("DENIED");
    expect(result.evidence).toHaveLength(0);

    const exists = await readFile(path.join(root, "src", "index.ts"), "utf-8").catch(() => null);
    expect(exists).toBeNull();
  });

  it("denies a command not named in the grant's resourceScope", async () => {
    const grant = await issueGrant({ scope: scope({ allowedOperations: ["RUN_COMMAND"], resourceScope: ["command:npm"] }) });
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: ["node"] });

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "RUN_COMMAND", command: "node", args: ["-e", "1"] }],
    });

    expect(result.actions[0]!.status).toBe("DENIED");
  });
});

describe("runRepositoryEditNTU — stale TaskCapsule", () => {
  it("denies a grant issued against a stateVersion the TaskCapsule has since moved past", async () => {
    await mkdirSrc();
    const grant = await issueGrant();
    await repos.taskCapsules.updateWithVersion(capsule.id, capsule.stateVersion, { title: "Retitled after the ask was made" });

    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });
    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "export const x = 3;\n" }],
    });

    expect(result.actions[0]!.status).toBe("DENIED");
    expect(result.actions[0]!.denialReason).toMatch(/stale/i);
  });
});

describe("runRepositoryEditNTU — expiry and revocation", () => {
  it("denies an already-expired grant", async () => {
    await mkdirSrc();
    const grant = await issueGrant({ expiresAt: new Date(Date.now() - 1000) });
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "x" }],
    });

    expect(result.actions[0]!.status).toBe("DENIED");
  });

  it("denies a revoked grant", async () => {
    await mkdirSrc();
    const grant = await issueGrant({ status: "REVOKED" });
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "x" }],
    });

    expect(result.actions[0]!.status).toBe("DENIED");
  });
});

describe("runRepositoryEditNTU — repeated consumption", () => {
  it("denies a second write attempt against an already-consumed single-use grant", async () => {
    await mkdirSrc();
    const grant = await issueGrant();
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });

    const first = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "export const x = 2;\n" }],
    });
    expect(first.actions[0]!.status).toBe("APPLIED");

    const second = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "WRITE_FILE", path: "src/index.ts", content: "export const x = 3;\n" }],
    });
    expect(second.actions[0]!.status).toBe("DENIED");
  });
});

describe("runRepositoryEditNTU — unsafe command / injection stays inert", () => {
  it("never runs a command outside the capability's own allowlist, even with a valid grant naming it", async () => {
    const grant = await issueGrant({ scope: scope({ allowedOperations: ["RUN_COMMAND"], resourceScope: ["command:node"] }) });
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] }); // capability itself allows nothing

    const result = await runRepositoryEditNTU(deps(capability), {
      taskCapsuleId: capsule.id,
      executionGrantId: grant.id,
      actions: [{ kind: "RUN_COMMAND", command: "node", args: ["-e", "1"] }],
    });

    expect(result.actions[0]!.status).toBe("FAILED");
    expect(result.run.status).toBe("FAILED");
  });
});

describe("runRepositoryEditNTU — missing prerequisites", () => {
  it("throws NotFoundError for a TaskCapsule that does not exist", async () => {
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });
    await expect(
      runRepositoryEditNTU(deps(capability), {
        taskCapsuleId: "00000000-0000-4000-8000-000000000000",
        executionGrantId: "00000000-0000-4000-8000-000000000000",
        actions: [],
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

async function mkdirSrc() {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.join(root, "src"), { recursive: true });
}
