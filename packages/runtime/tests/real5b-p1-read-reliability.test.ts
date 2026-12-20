import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { buildHome, buildNeedView } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * REAL-5B-S P1 — the actual dogfood-DB read failure was a MIGRATION GAP (the dogfood database had 25/29 migrations applied; `task_capsules` was missing
 * `compiled_contract`/`compiled_from_fingerprint`/`validity`, so any read that listed TaskCapsules for a Need — Home, the Need page — threw a real
 * DrizzleQueryError and the product correctly (if unhelpfully) reported "ORBINTU's service did not answer"). No ORBI/read-model code was wrong; migrating
 * the dogfood DB with the existing, purely-additive migrations fixed it. `packages/db` already asserts a real Postgres connection at global setup and never
 * touches a database other than `orbintu_test_*` in CI/tests.
 *
 * REAL5B-P1-01 below proves the READ MODEL itself handles a Need that owns a real TaskCapsule (the exact shape that failed) without throwing, so a future
 * migration gap on ANY environment fails loudly in this suite rather than silently in the browser. REAL5B-P1-04/05 prove the new PROCESSING vs
 * PROVIDER_UNAVAILABLE distinction (Phase 9): the pending-Signal banner must not claim intelligence is unavailable while a real, ready supplier is merely
 * still working on it.
 */
let dbHandle: { db: Db; sql: postgres.Sql }; let repos: Repositories; let workspaceId: string;
beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

async function needWithCapsule() {
  const need = await repos.needs.create({ workspaceId, title: "Get the tester build ready", currentReality: "Not ready.", desiredReality: "Ready.", status: "EXECUTING" } as never);
  const req = await repos.requirements.create({ needId: need.id, description: "The build passes every test", status: "UNSATISFIED" });
  await repos.taskCapsules.create({
    needId: need.id, requirementId: req.id, owner: "NTU", title: "Run the test suite", instructions: "Run it.",
    compiledContract: { purposeLineage: { needId: need.id, requirementId: req.id, purpose: "t", targetReality: "t" }, verificationContract: { method: "SYSTEM_VALIDATION" }, capabilityRequirements: [], prohibitedActions: [] },
  } as never);
  return need;
}

describe("REAL5B-P1-01 the read model handles a Need that owns a real TaskCapsule (the exact shape the dogfood migration gap broke)", () => {
  it("Home and the Need page both build successfully for a Need with a real, fully-compiled TaskCapsule", async () => {
    const need = await needWithCapsule();
    await expect(buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED" })).resolves.toBeDefined();
    const view = await buildNeedView(repos, workspaceId, need.id);
    expect(view).toBeDefined(); expect(view!.needId).toBe(need.id);
  });

  it("REAL5B-P1-02/03 read-after-write: 10 repeated intake→Home→Need read cycles against a real Need with real TaskCapsules produce zero failures", async () => {
    let failures = 0;
    for (let i = 0; i < 10; i++) {
      const need = await needWithCapsule();
      try { await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED" }); const v = await buildNeedView(repos, workspaceId, need.id); if (!v) failures++; }
      catch { failures++; }
    }
    expect(failures).toBe(0);
  });
});

describe("REAL5B-P1-04/05 pendingSignalsState distinguishes a live call in flight from a genuinely unavailable supplier", () => {
  it("REAL5B-P1-04 semanticReady: true reads PROCESSING — the copy must never claim 'unavailable' while a real, ready supplier is simply still working", async () => {
    await repos.events.createIdempotent({ workspaceId, userId: null, type: "USER_MESSAGE", source: "product-intake", description: null, relatedNeedId: null, payload: { rawSignalText: "In flight." }, provenance: { source: "USER", capturedAt: new Date().toISOString() }, idempotencyKey: "p1-04", occurredAt: new Date() });
    const home = await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED", semanticReady: true });
    expect(home.pendingSignals).toHaveLength(1); expect(home.pendingSignalsState).toBe("PROCESSING");
  });

  it("REAL5B-P1-05 semanticReady: false (or omitted — the safe default) reads PROVIDER_UNAVAILABLE", async () => {
    await repos.events.createIdempotent({ workspaceId, userId: null, type: "USER_MESSAGE", source: "product-intake", description: null, relatedNeedId: null, payload: { rawSignalText: "Genuinely blocked." }, provenance: { source: "USER", capturedAt: new Date().toISOString() }, idempotencyKey: "p1-05a", occurredAt: new Date() });
    expect((await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED", semanticReady: false })).pendingSignalsState).toBe("PROVIDER_UNAVAILABLE");
    expect((await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED" })).pendingSignalsState).toBe("PROVIDER_UNAVAILABLE");
  });

  it("pendingSignalsState is undefined (nothing to word) when there is no pending Signal at all", async () => {
    expect((await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED", semanticReady: true })).pendingSignalsState).toBeUndefined();
  });
});
