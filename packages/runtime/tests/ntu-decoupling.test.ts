import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createStructuredInspectionPlanningPort, type NTUPlanningProvider } from "@orbintu/ntu-core";
import { createFakeInspectionPlanningPort } from "@orbintu/ntu-core/testing";
import { dispatchTaskCapsule } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * NTU / ORBI INTELLIGENCE DECOUPLING. ORBI's model supply (ModelGateway, NVIDIA credentials, catalog) is the ORBI plane; NTU is the user's execution
 * runtime. A Task Capsule is the only handoff: ORBI's reasoning provider must be unreachable from NTU dispatch, with NO fallback when NTU has no planner.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const APPS_WEB_ROOT = path.join(REPO_ROOT, "apps/web");
const SENTINEL_KEY = `sentinel-orbi-nvidia-key-${randomUUID()}`;

beforeAll(() => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { ({ workspaceId } = await seedWorkspace(dbHandle.sql)); });
afterEach(async () => { await resetDatabase(dbHandle.sql); vi.unstubAllEnvs(); });

async function capsuleFor(title = "Check the build script") {
  const need = await repos.needs.create({ workspaceId, title: "Get the app ready for release", status: "UNDERSTANDING" });
  const requirement = await repos.requirements.create({ needId: need.id, description: "The build script must exist", status: "UNSATISFIED" });
  const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title });
  return { need, requirement, capsule };
}
const baseDeps = () => ({ needs: repos.needs, requirements: repos.requirements, taskCapsules: repos.taskCapsules, ntuRuns: repos.ntuRuns, evidence: repos.evidence, authorizedRoot: APPS_WEB_ROOT });
const readPackageJson: NTUPlanningProvider = createFakeInspectionPlanningPort({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "package.json" }] });

describe("ORBI's reasoning provider cannot reach NTU", () => {
  it("dispatch deps no longer accept it: even if one is smuggled in, it is never called and NTU gets no plan", async () => {
    const { capsule } = await capsuleFor();
    const orbiProvider = { name: "ORBI_NVIDIA_ROUTER", profile: undefined, reason: vi.fn(async () => ({ content: JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "package.json" }] }) })) };
    const outcome = await dispatchTaskCapsule({ ...baseDeps(), reasoningProvider: orbiProvider, providerInvocations: repos.providerInvocations } as never, capsule.id);
    expect(outcome).toMatchObject({ kind: "NO_PLAN", reason: "NO_NTU_PLANNING_PROVIDER" });
    expect(orbiProvider.reason).not.toHaveBeenCalled();
  });

  it("with no NTU planning provider the result is NO_PLAN, no NTU run is created and no Evidence is fabricated — no fallback to ORBI", async () => {
    vi.stubEnv("MODEL_PROVIDER", "NVIDIA_NIM");
    vi.stubEnv("MODEL_API_KEY", SENTINEL_KEY);
    const { capsule, requirement } = await capsuleFor();
    expect(await dispatchTaskCapsule(baseDeps(), capsule.id)).toEqual({ taskCapsuleId: capsule.id, kind: "NO_PLAN", reason: "NO_NTU_PLANNING_PROVIDER" });
    expect(await dbHandle.sql`SELECT 1 FROM ntu_runs`).toHaveLength(0);
    expect(await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).toEqual([]);
  });

  it("source guard: NTU dispatch/execution code never imports ORBI's model gateway, credential pool or catalog", () => {
    for (const file of ["execution.ts", "ntu-execution.ts", "execution-provider.ts", "sandbox.ts"]) {
      const code = readFileSync(path.join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code, file).not.toMatch(/model-gateway|reasoningProvider|ReasoningProvider|credential-?pool|createModelCatalogRouter|ORBINTU_NVIDIA|MODEL_API_KEY/);
    }
  });
});

describe("an injected NTU planning provider works, within the Task Capsule's authority", () => {
  it("drives real bounded inspection and records real Evidence; it receives only capsule-derived input", async () => {
    const { capsule, requirement } = await capsuleFor();
    const seen: unknown[] = [];
    const planning: NTUPlanningProvider = { async plan(input) { seen.push(input); return readPackageJson.plan(input); } };
    const outcome = await dispatchTaskCapsule({ ...baseDeps(), planning }, capsule.id);
    expect(outcome.kind).toBe("COMPLETED");
    expect(seen).toEqual([{ taskCapsuleId: capsule.id, title: "Check the build script", description: undefined }]);
    expect((await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).length).toBeGreaterThan(0);
  });

  it("authority constraints are unchanged: a plan reaching outside the authorized root is denied by the capability boundary", async () => {
    const { capsule } = await capsuleFor("Suspicious");
    const planning = createStructuredInspectionPlanningPort({ async complete() { return JSON.stringify({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "../../.env" }] }); } });
    expect((await dispatchTaskCapsule({ ...baseDeps(), planning }, capsule.id)).kind).toBe("FAILED");
  });

  it("the legacy capsule gates still hold with a planner present: a stale Requirement is never re-dispatched", async () => {
    const { capsule, requirement } = await capsuleFor();
    await repos.requirements.updateWithVersion(requirement.id, requirement.stateVersion, { status: "VERIFIED" });
    expect(await dispatchTaskCapsule({ ...baseDeps(), planning: readPackageJson }, capsule.id)).toMatchObject({ kind: "NOT_APPLICABLE" });
  });
});

describe("NTU completion is evidence, never closure", () => {
  it("a COMPLETED NTU run does not verify the Requirement and does not complete the Need — ORBI verification must follow", async () => {
    const { capsule, need, requirement } = await capsuleFor();
    expect((await dispatchTaskCapsule({ ...baseDeps(), planning: readPackageJson }, capsule.id)).kind).toBe("COMPLETED");
    expect((await repos.requirements.getById(requirement.id))?.status).not.toBe("VERIFIED");
    expect((await repos.needs.getById(need.id))?.status).not.toBe("COMPLETED");
  });
});

describe("no ORBI/NVIDIA credential appears in NTU state, events, evidence or telemetry", () => {
  it("with an ORBI provider and key present in the process environment, nothing NTU writes contains it", async () => {
    vi.stubEnv("MODEL_PROVIDER", "NVIDIA_NIM");
    vi.stubEnv("MODEL_API_KEY", SENTINEL_KEY);
    vi.stubEnv("ORBINTU_NVIDIA_CREDENTIAL_POOLS", JSON.stringify([{ alias: "nvidia-founder-a", credentialRef: "env:MODEL_API_KEY", billingClass: "FREE_DEVELOPMENT" }]));
    const { capsule } = await capsuleFor();
    // `provider_invocations` is not truncated by the shared test reset, so measure only what THIS dispatch adds.
    const invocationsBefore = (await dbHandle.sql`SELECT count(*)::int AS n FROM provider_invocations`)[0]!.n as number;
    const outcome = await dispatchTaskCapsule({ ...baseDeps(), planning: readPackageJson }, capsule.id);
    const dump = JSON.stringify({
      outcome,
      runs: await dbHandle.sql`SELECT row_to_json(t) FROM ntu_runs t`,
      events: await dbHandle.sql`SELECT row_to_json(t) FROM ntu_events t`,
      evidence: await dbHandle.sql`SELECT row_to_json(t) FROM evidence t`,
      capsules: await dbHandle.sql`SELECT row_to_json(t) FROM task_capsules t`,
    });
    expect(dump).not.toContain(SENTINEL_KEY);
    expect(dump).not.toMatch(/nvidia-founder|NVIDIA_NIM|credentialPool/i);
    expect((await dbHandle.sql`SELECT count(*)::int AS n FROM provider_invocations`)[0]!.n).toBe(invocationsBefore); // NTU planning writes no ORBI model telemetry
  });
});
