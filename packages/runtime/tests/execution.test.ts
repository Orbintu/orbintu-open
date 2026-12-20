import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createStructuredInspectionPlanningPort, type NTUPlanningProvider } from "@orbintu/ntu-core";
import { dispatchTaskCapsule } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;

// The real apps/web directory of this monorepo — NTU only ever reads
// from here in this test; nothing writes. Same real fixture
// packages/loop's own golden-path-launch-readiness.test.ts already uses.
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const APPS_WEB_ROOT = path.join(REPO_ROOT, "apps/web");

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  ({ workspaceId, userId } = await seedWorkspace(dbHandle.sql));
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

/** A deterministic, TEST-ONLY NTU planner: NTU's own planning port over a fake NTU-owned model that replies with `content`. No ORBI ReasoningProvider is involved. */
function providerReturning(content: string): NTUPlanningProvider {
  return createStructuredInspectionPlanningPort({ async complete() { return content; } });
}

async function createNtuTaskCapsule(needTitle: string, requirementDescription: string, capsuleTitle: string, resourceRefs?: string[]) {
  const need = await repos.needs.create({ workspaceId, title: needTitle, status: "UNDERSTANDING" });
  const requirement = await repos.requirements.create({ needId: need.id, description: requirementDescription, status: "UNSATISFIED" });
  const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: capsuleTitle, resourceRefs });
  return { need, requirement, capsule };
}

function deps(planning: NTUPlanningProvider | undefined, includeDeviceResources = false) {
  return {
    needs: repos.needs,
    requirements: repos.requirements,
    taskCapsules: repos.taskCapsules,
    ntuRuns: repos.ntuRuns,
    evidence: repos.evidence,
    ...(planning ? { planning } : {}),
    authorizedRoot: APPS_WEB_ROOT,
    ...(includeDeviceResources ? { deviceResources: repos.deviceResources } : {}),
  };
}

describe("dispatchTaskCapsule — RR-08 real Execution Runtime Handoff (EXECUTION_MECHANISM_PROVEN)", () => {
  it("with no NTU planning provider, honestly reports NO_PLAN and never runs NTU on a fabricated plan", async () => {
    const { capsule } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script");

    const outcome = await dispatchTaskCapsule(deps(undefined), capsule.id);

    expect(outcome.kind).toBe("NO_PLAN");
  });

  it("EXECUTION_MECHANISM_PROVEN: a real, scripted plan genuinely drives runInspectionNTU — real filesystem reads, real Evidence, regardless of provider state", async () => {
    const { capsule, requirement } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script");
    const provider = providerReturning(
      JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "package.json" }], rationale: "verify the build script" }),
    );

    const outcome = await dispatchTaskCapsule(deps(provider), capsule.id);

    expect(outcome.kind).toBe("COMPLETED");
    if (outcome.kind === "COMPLETED" || outcome.kind === "FAILED") {
      expect(outcome.result.run.status).toBe("COMPLETED");
      expect(outcome.result.evidence.length).toBeGreaterThan(0);
      // The real, actually-observed content — not a scripted outcome.
      expect(outcome.result.evidence[0]!.content).toContain("next build");
    }
    const persistedEvidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
    expect(persistedEvidence.length).toBeGreaterThan(0);
  });

  it("NOT_APPLICABLE for a non-existent TaskCapsule, never throwing", async () => {
    const outcome = await dispatchTaskCapsule(deps(undefined), "00000000-0000-4000-8000-000000000000");
    expect(outcome.kind).toBe("NOT_APPLICABLE");
  });

  it("NOT_APPLICABLE for a real, non-NTU-owned TaskCapsule — never silently dispatches human-owned work", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Decide the pricing model", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "A pricing model must be chosen", status: "UNSATISFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "USER", title: "Choose a pricing model" });

    const outcome = await dispatchTaskCapsule(deps(undefined), capsule.id);

    expect(outcome.kind).toBe("NOT_APPLICABLE");
  });

  it("a plan that tries to read outside the authorized root is denied by the real capability boundary, never silently escaping the sandbox", async () => {
    const { capsule } = await createNtuTaskCapsule("Suspicious task", "x", "Read something outside the sandbox");
    const provider = providerReturning(JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "../../.env" }] }));

    const outcome = await dispatchTaskCapsule(deps(provider), capsule.id);

    expect(outcome.kind).toBe("FAILED");
  });
});

describe("dispatchTaskCapsule — RR-15 real runtime failure proofs", () => {
  it("STALE TASK CAPSULE: a real TaskCapsule formed against a Requirement that has since reached VERIFIED is refused, never re-run against a Requirement nothing needs resolved anymore", async () => {
    const { capsule, requirement } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script");
    // Real state change underneath the capsule, exactly as a prior, independent NTU dispatch + verification pass would produce.
    await repos.requirements.updateWithVersion(requirement.id, requirement.stateVersion, { status: "VERIFIED" });
    const provider = providerReturning(
      JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "package.json" }] }),
    );

    const outcome = await dispatchTaskCapsule(deps(provider), capsule.id);

    expect(outcome.kind).toBe("NOT_APPLICABLE");
    // No new Evidence was appended for an already-resolved Requirement.
    const evidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
    expect(evidence).toHaveLength(0);
  });

  it("STALE TASK CAPSULE: a Requirement marked NOT_APPLICABLE (e.g. by a real correction) also refuses dispatch", async () => {
    const { capsule, requirement } = await createNtuTaskCapsule("Old task", "No longer needed", "Check something");
    await repos.requirements.updateWithVersion(requirement.id, requirement.stateVersion, { status: "NOT_APPLICABLE" });

    const outcome = await dispatchTaskCapsule(deps(undefined), capsule.id);

    expect(outcome.kind).toBe("NOT_APPLICABLE");
  });

  it("RESOURCE DISAPPEARS: a real plan reading a file that no longer exists produces a genuine, usable, not-found observation — never a crash, never a fabricated success", async () => {
    const { capsule, requirement } = await createNtuTaskCapsule("Check a file that will vanish", "The file must exist", "Read the missing file");
    const provider = providerReturning(
      JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "definitely-does-not-exist.json" }] }),
    );

    const outcome = await dispatchTaskCapsule(deps(provider), capsule.id);

    // A missing file is a real, mechanically legitimate observation for a read-only capability — not an authorization violation, so the run genuinely COMPLETES.
    expect(outcome.kind).toBe("COMPLETED");
    if (outcome.kind === "COMPLETED") {
      const observation = JSON.parse(outcome.result.evidence[0]!.content) as { exists: boolean };
      expect(observation.exists).toBe(false);
    }
    const evidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
    expect(evidence.length).toBeGreaterThan(0);
  });

  it("BLOCKED: a real, non-path-escape filesystem error (permission denied) is recorded as BLOCKED, not silently swallowed or misreported as TASK_SCOPE_WRONG", async () => {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path2 = await import("node:path");
    const deniedRoot = await fs.mkdtemp(path2.join(os.tmpdir(), "orbintu-rr15-"));
    const deniedFile = path2.join(deniedRoot, "secret.txt");
    await fs.writeFile(deniedFile, "cannot read this");
    await fs.chmod(deniedFile, 0o000);

    try {
      const { capsule, requirement } = await createNtuTaskCapsule("Read a permission-denied file", "x", "Read the file");
      const provider = providerReturning(JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "secret.txt" }] }));

      const outcome = await dispatchTaskCapsule({ ...deps(provider), authorizedRoot: deniedRoot }, capsule.id);

      expect(outcome.kind).toBe("FAILED");
      if (outcome.kind === "FAILED") {
        const blockedEvent = outcome.result.events.find((event) => event.type === "BLOCKED");
        expect(blockedEvent).toBeTruthy();
        expect(outcome.result.events.some((event) => event.type === "TASK_SCOPE_WRONG")).toBe(false);
      }
      const evidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
      expect(evidence).toHaveLength(0);
    } finally {
      await fs.chmod(deniedFile, 0o644);
      await fs.rm(deniedRoot, { recursive: true, force: true });
    }
  });

  describe("PLATFORM-11 prep — real device availability gate", () => {
    it("a capsule with no resourceRefs behaves identically to every pre-PLATFORM-11 capsule (regression safety)", async () => {
      const { capsule } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script");
      const outcome = await dispatchTaskCapsule(deps(undefined, true), capsule.id);
      expect(outcome.kind).toBe("NO_PLAN"); // unchanged from the no-resourceRefs baseline test above
    });

    it("a capsule naming an unavailable device resource returns WAITING_EXECUTION_ENVIRONMENT and never dispatches", async () => {
      const device = await repos.deviceResources.upsert({ workspaceId, ownerUserId: userId, deviceId: "laptop-1", type: "REPOSITORY", displayName: "MacBook checkout", availability: "UNAVAILABLE" });
      const { capsule, requirement } = await createNtuTaskCapsule("Run the local build", "The build must pass", "Run build", [device.id]);

      const outcome = await dispatchTaskCapsule(deps(undefined, true), capsule.id);

      expect(outcome).toMatchObject({ kind: "WAITING_EXECUTION_ENVIRONMENT", reason: expect.stringContaining("MacBook checkout") });
      // The Need must stay active — WAITING_EXECUTION_ENVIRONMENT is never treated as stale/terminal.
      const need = await repos.needs.getById(requirement.needId);
      expect(need?.status).not.toBe("CANCELLED");
      const evidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
      expect(evidence).toHaveLength(0); // never ran NTU, so never fabricated Evidence
    });

    it("a capsule naming an AVAILABLE device resource proceeds past the gate exactly as before", async () => {
      const device = await repos.deviceResources.upsert({ workspaceId, ownerUserId: userId, deviceId: "laptop-1", type: "REPOSITORY", displayName: "MacBook checkout", availability: "AVAILABLE" });
      const { capsule } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script", [device.id]);

      const outcome = await dispatchTaskCapsule(deps(undefined, true), capsule.id);
      expect(outcome.kind).toBe("NO_PLAN"); // reached the real planning step, same as the no-resourceRefs case
    });

    it("without the deviceResources dep, a capsule naming device resources waits (fail-closed) instead of dispatching unchecked", async () => {
      const device = await repos.deviceResources.upsert({ workspaceId, ownerUserId: userId, deviceId: "laptop-1", type: "REPOSITORY", displayName: "MacBook checkout", availability: "AVAILABLE" });
      const { capsule, requirement } = await createNtuTaskCapsule("Get the app ready for release", "The build script must exist", "Check the build script", [device.id]);

      const outcome = await dispatchTaskCapsule(deps(undefined, false), capsule.id);
      expect(outcome.kind).toBe("WAITING_EXECUTION_ENVIRONMENT");
      expect(await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).toHaveLength(0);
    });

    it("a capsule naming an unknown device resource never dispatches", async () => {
      const { capsule, requirement } = await createNtuTaskCapsule("Run the local build", "The build must pass", "Run build", [randomUUID()]);

      const outcome = await dispatchTaskCapsule(deps(undefined, true), capsule.id);
      expect(outcome).toMatchObject({ kind: "NOT_APPLICABLE", reason: expect.stringContaining("not registered in this workspace") });
      expect(await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).toHaveLength(0);
    });

    it("tenant isolation: a capsule cannot target another workspace's device, and learns nothing about it", async () => {
      const other = await seedWorkspace(dbHandle.sql);
      const foreignDevice = await repos.deviceResources.upsert({ workspaceId: other.workspaceId, ownerUserId: other.userId, deviceId: "other-laptop", type: "REPOSITORY", displayName: "Someone else's checkout", availability: "AVAILABLE" });
      const { capsule, requirement } = await createNtuTaskCapsule("Run the local build", "The build must pass", "Run build", [foreignDevice.id]);

      const outcome = await dispatchTaskCapsule(deps(undefined, true), capsule.id);
      expect(outcome).toMatchObject({ kind: "NOT_APPLICABLE", reason: `device resource ${foreignDevice.id} is not registered in this workspace` });
      expect(JSON.stringify(outcome)).not.toContain("Someone else's checkout");
      expect(await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).toHaveLength(0);
    });
  });
});
