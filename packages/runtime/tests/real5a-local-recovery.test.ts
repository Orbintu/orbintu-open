import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createLocalReasoningProvider, type ReasoningProvider } from "@orbintu/model-gateway";
import { buildHome, buildTrustDetails, describeIntelligence, listPendingSignals, replayPendingSignals, submitIntake } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/** REAL-5A: saved-Signal recovery driven by a LOCAL provider that goes down and comes back (fake HTTP; no model). */
let dbHandle: { db: Db; sql: postgres.Sql }; let repos: Repositories; let workspaceId: string; let userId: string;
beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; userId = s.userId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

const sig = JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "r", confidence: 0.9, alternativeCategories: [] });
function localServer() {
  const state = { up: false, calls: 0 };
  const fetchImpl = (async () => {
    state.calls += 1;
    if (!state.up) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    return { ok: true, status: 200, json: async () => ({ id: `c${state.calls}`, model: "local-m", choices: [{ message: { content: sig } }] }), text: async () => "" };
  }) as unknown as typeof fetch;
  // A fresh adapter instance stands in for "the process restarted": nothing but the database survives.
  const provider = (): ReasoningProvider => createLocalReasoningProvider({ baseUrl: "http://127.0.0.1:11434", model: "local-m", fetchImpl });
  return { state, provider };
}
const deps = (p: ReasoningProvider) => ({ events: repos.events, needs: repos.needs, reasoningProvider: p, projectSource: repos.projects, decisionSink: repos.decisionQueue });
const needCount = async () => (await repos.needs.listByWorkspace(workspaceId)).length;

describe("REAL5A local semantics + pending Signal recovery", () => {
  it("REAL5A-09 local runtime down: the Signal is saved and stays pending with plain product language (no ECONNREFUSED), and nothing is created", async () => {
    const s = localServer();
    const r = await submitIntake(repos, s.provider(), { workspaceId, userId, text: "Get the tester build ready." });
    expect(r).toMatchObject({ accepted: true, state: "FAILED_RECOVERABLY", needId: null });
    expect(JSON.stringify(r)).not.toMatch(/ECONNREFUSED|fetch failed|127\.0\.0\.1|11434/);
    expect(r.message).toBe("Received and saved. ORBINTU saved this request, but semantic intelligence is currently unavailable. It will pick it up, in order, as soon as it is back.");
    expect(await needCount()).toBe(0);
    const home = await buildHome(repos, workspaceId, { providerName: "LOCAL_SELF_HOSTED", providerModel: "local-m" });
    expect(home.pendingSignals).toHaveLength(1);
    expect(home.intelligence).toMatchObject({ mode: "LOCAL", detail: { model: "local-m", runsOn: "THIS_MACHINE" } });
  });

  it("REAL5A-10/11 restoration replays the Signal EXACTLY ONCE, across a restart, a duplicate tick and a concurrent replay", async () => {
    const s = localServer();
    await submitIntake(repos, s.provider(), { workspaceId, userId, text: "Get the tester build ready." });
    expect(await replayPendingSignals(deps(s.provider()), workspaceId)).toMatchObject({ processed: 0, stillPending: 1 });
    expect((await listPendingSignals(repos.events, workspaceId))).toHaveLength(1); // restart between stages: state lives only in the database
    s.state.up = true;
    const [a, b] = await Promise.all([replayPendingSignals(deps(s.provider()), workspaceId), replayPendingSignals(deps(s.provider()), workspaceId)]);
    expect(a.processed + b.processed).toBeGreaterThanOrEqual(1);
    expect(await needCount()).toBe(1);
    const dup = await replayPendingSignals(deps(s.provider()), workspaceId); // duplicate tick
    expect(dup.attempted).toBe(0); expect(await needCount()).toBe(1);
    expect(await listPendingSignals(repos.events, workspaceId)).toEqual([]);
  });

  it("REAL5A-24 the product shows the semantic supplier honestly: local model (on this machine), unavailable, development-assisted, cloud — and a local model is never called the live provider", () => {
    const local = buildTrustDetails({ providerName: "LOCAL_SELF_HOSTED", providerModel: "qwen-local" }).intelligence;
    expect(local).toMatchObject({ mode: "LOCAL", label: "Local model", detail: { model: "qwen-local", runsOn: "THIS_MACHINE" } }); expect(local.note).toMatch(/running locally on this device/);
    expect(buildTrustDetails({ providerName: "NO_PROVIDER_CONFIGURED" }).intelligence).toMatchObject({ mode: "NONE", label: "Intelligence not connected" });
    expect(describeIntelligence("AGENT_ASSISTED_DEV")).toMatchObject({ mode: "AGENT_ASSISTED_DEV" });
    expect(describeIntelligence("ANTHROPIC", { model: "m" })).toMatchObject({ mode: "LIVE", detail: { runsOn: "CLOUD_SERVICE" } });
    expect(JSON.stringify(local)).not.toMatch(/LIVE_PROVIDER|ECONN|127\.0\.0\.1/);
  });
});

describe("SOV0A intake message follows the structured outcome, not model prose", () => {
  it("a model rationale containing 'ambiguous'/'ask' never produces 'check Needs you' unless a decision is actually required", async () => {
    const respond = (category: string, rationale: string): ReasoningProvider => ({ name: "LOCAL_SELF_HOSTED", async reason() { return { content: JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category, rationale, confidence: 0.6, alternativeCategories: [] }) }; } });
    const wait = await submitIntake(repos, respond("RESOURCE", "The signal is ambiguous and I would need to ask for more context."), { workspaceId, userId, text: "Find out whether the tester build is ready." });
    expect(wait.needId).toBeNull(); expect(wait.message).not.toMatch(/check Needs you/); expect(wait.message).toMatch(/not something it can act on yet|did not turn this into a request/);
    const noAction = await submitIntake(repos, respond("NO_ACTION", "ambiguous ask, nothing to do"), { workspaceId, userId, text: "ok thanks" });
    expect(noAction.message).not.toMatch(/check Needs you/);
  });
});
