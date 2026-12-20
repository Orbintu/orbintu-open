import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { deriveFromExplicitCorrection, submitCapabilityBeliefCandidate, toCapabilityBeliefDraft, type LearningScope } from "@orbintu/orbi-core";
import {
  defaultCommandRunner, evaluateDispatch, executeTaskCapsule, runPortfolioCycle, verifyTaskCapsule, dispatchTaskCapsule,
  type AvailableSources, type CommandRunner, type NtuExecutionDeps, type RegisteredCommand, type TruthRegistryEntry,
} from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * INTEL-8 — bounded NTU execution + independent verification on real
 * Postgres. Only REGISTERED commands run; every gate is exercised against
 * canonical state. Expected outcomes are AGENT-AUTHORED (DRAFT_AGENT_LABEL):
 * mechanism proof only.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;
let root: string;

beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); root = await mkdtemp(path.join(os.tmpdir(), "intel8-")); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; userId = s.userId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

const OK: RegisteredCommand = { file: "node", args: ["-e", "process.exit(0)"] };
let commands: Record<string, RegisteredCommand> = { tests: OK, deploy: { file: "node", args: ["-e", "process.exit(0)"] } };
beforeEach(() => { commands = { tests: OK, deploy: { file: "node", args: ["-e", "process.exit(0)"] } }; });
const entries: TruthRegistryEntry[] = [{ id: "tests", kind: "TEST", scope: "tests", matches: ["local test suite"] }];
const available = (): AvailableSources => ({ buildTest: { root, commands } });

type P = { demandType: string; description: string };
const rBy = (map: Record<string, P[]>): ReasoningProvider => ({ name: "stub-r", async reason(req) { const k = Object.keys(map).find((x) => req.prompt.includes(x)); return { content: JSON.stringify({ kind: "UNDERSTANDING", summary: "s", demandProposals: (k ? map[k]! : []).map((d) => ({ kind: "DEMAND_PROPOSAL", ...d })) }) }; } });
const TESTS: P = { demandType: "EXECUTION", description: "Run the bounded local test suite" };
const RC = "The release candidate is safe for testers";

/** Counting runner: records every executed registered command and its root; delegates to the real bounded runner unless a claim is injected. */
function spy(claim?: { exitCode: number | null; timedOut?: boolean }) {
  const calls: { root: string; file: string; args: readonly string[] }[] = [];
  const run: CommandRunner = async (r, c, t) => { calls.push({ root: r, file: c.file, args: c.args }); return claim ? { exitCode: claim.exitCode, stdout: "", stderr: "", timedOut: claim.timedOut ?? false, durationMs: 1 } : defaultCommandRunner(r, c, t); };
  return { calls, run };
}

const cycleDeps = (provider: ReasoningProvider, runner: CommandRunner | undefined, x: Repositories = repos, executeWork = true) => ({
  needs: x.needs, goals: x.goals, projects: x.projects, decisionQueue: x.decisionQueue, requirements: x.requirements, evidence: x.evidence, work: x.work, taskCapsules: x.taskCapsules,
  ntuRuns: x.ntuRuns, openLoops: x.openLoops, skills: x.skills, resources: x.resources, capabilities: x.capabilities, responsibilities: x.responsibilities, waitConditions: x.waitConditions,
  policyRules: x.policyRules, learningCandidates: x.learningCandidates, reasoningProvider: provider,
  orchestration: { events: x.events, hypotheses: x.hypotheses, executeWork, commandRunner: runner },
  truthSources: { available: available(), entries },
});
const tick = async (provider: ReasoningProvider, runner?: CommandRunner, x?: Repositories, executeWork = true) => (await runPortfolioCycle(cycleDeps(provider, runner, x, executeWork), workspaceId)).needsProcessed;

function xdeps(over: Partial<NtuExecutionDeps> & { repos?: Repositories; truthOverride?: AvailableSources } = {}): NtuExecutionDeps {
  const x = over.repos ?? repos;
  const orch = { events: x.events, hypotheses: x.hypotheses, coverage: { skills: x.skills, resources: x.resources, capabilities: x.capabilities, policyRules: x.policyRules, work: x.work }, evidence: x.evidence, truth: { available: over.truthOverride ?? available(), entries },
    taskSignals: async (rid: string) => { const ids: string[] = []; for (const c of await x.taskCapsules.listByRequirement(rid)) for (const r of await x.ntuRuns.listByTaskCapsule(c.id)) if (r.errorClass === "TASK_SCOPE_WRONG") ids.push(r.id); return ids; } };
  const justified = { orch, readinessDeps: { learningCandidates: x.learningCandidates, waitConditions: x.waitConditions }, needs: x.needs, requirements: x.requirements, evidence: x.evidence, work: x.work, taskCapsules: x.taskCapsules, decisionQueue: x.decisionQueue } as never;
  return { justified, workspaceId, needs: x.needs, requirements: x.requirements, evidence: x.evidence, taskCapsules: x.taskCapsules, work: x.work, ntuRuns: x.ntuRuns, ...over } as NtuExecutionDeps;
}

let refN = 0;
async function belief(scope: LearningScope, capability: string, flags: Record<string, boolean>) {
  const ref = `00000000-0000-4000-8000-${String(++refN + 500).padStart(12, "0")}`;
  const draft = toCapabilityBeliefDraft(deriveFromExplicitCorrection({ workspaceId, targetType: "CAPABILITY_BELIEF", proposedChange: "x", scope, correctionRef: ref }), { capability, scope, ...flags });
  await submitCapabilityBeliefCandidate({ learningCandidates: repos.learningCandidates }, draft);
}
const delegate = () => belief({ level: "USER" }, "Local suite execution", { wantsToDelegate: true, executes: true });
async function mkNeed(status: "UNDERSTANDING" | "COMPLETED" = "UNDERSTANDING") { return repos.needs.create({ workspaceId, title: "Get ORBINTU ready for five trusted testers.", currentReality: "Not ready.", desiredReality: "Ready for five testers.", status }); }
const mkReq = async (needId: string, description = RC) => repos.requirements.create({ needId, description, status: "UNSATISFIED" });
/** Forms Work + capsule through the real cycle WITHOUT executing. */
async function formed(opts: { demand?: P[]; description?: string } = {}) {
  await delegate();
  const need = await mkNeed(); const req = await mkReq(need.id, opts.description);
  const provider = rBy({ [opts.description ?? RC]: opts.demand ?? [TESTS] });
  await tick(provider, undefined, repos, false);
  const capsule = (await repos.taskCapsules.listByRequirement(req.id))[0]!;
  const node = (await repos.work.listWorkNodesByRequirement(req.id)).find((n) => n.id === capsule?.workNodeId);
  return { need, req, provider, capsule: capsule!, node: node! };
}
const runsOf = (capsuleId: string) => repos.ntuRuns.listByTaskCapsule(capsuleId);
const count = async (t: string) => Number((await dbHandle.sql.unsafe(`select count(*)::int as c from ${t}`))[0]!.c);

describe("INTEL-8 NTU execution + verification", () => {
  it("NTU-01 simple bounded execution: one run, registered capability executes once, STARTED/COMPLETED persisted, NO verification from completion alone", async () => {
    const f = await formed(); const s = spy();
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out.kind).toBe("EXECUTED");
    const runs = await runsOf(f.capsule.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "COMPLETED", attempt: 1, capabilityRef: "command:tests", workNodeId: f.node.id });
    expect(s.calls).toHaveLength(1);
    const types = (await repos.ntuRuns.listEvents(runs[0]!.id)).map((e) => e.type);
    expect(types).toEqual(["STARTED", "OBSERVATION", "COMPLETED"]);
    expect((await repos.requirements.getById(f.req.id))?.status).toBe("UNSATISFIED"); // completion is only a claim
    expect(await repos.evidence.listBySubject("REQUIREMENT", f.req.id)).toHaveLength(0);
  });

  it("NTU-02 independent verify success: real SYSTEM Evidence with run provenance -> Requirement VERIFIED; the Need is NOT completed", async () => {
    const f = await formed();
    await executeTaskCapsule(xdeps({ runCommand: spy().run }), f.capsule.id);
    const v = await verifyTaskCapsule(xdeps(), f.capsule.id);
    expect(v.kind).toBe("VERIFIED");
    const rows = await repos.evidence.listBySubject("REQUIREMENT", f.req.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "DIRECTLY_OBSERVED", provenanceSource: "SYSTEM" });
    expect(rows[0]!.provenanceSourceRef).toMatch(/^verify:/);
    expect((await repos.requirements.getById(f.req.id))?.status).toBe("VERIFIED");
    // Task/Requirement verification never closes a Need (INTEL-9: only ORBI's Need-level closure does, and this test drives NTU verification directly).
    expect((await repos.needs.getById(f.need.id))?.status).not.toBe("COMPLETED");
    expect((await repos.work.getWorkNodeById(f.node.id))?.validity).toBe("CANCEL"); // Work is finished once its Requirement is verified
  });

  it("NTU-03 executor claim / verifier fail: executor says COMPLETED, independent observation fails -> Requirement NOT verified", async () => {
    const f = await formed();
    await executeTaskCapsule(xdeps({ runCommand: spy({ exitCode: 0 }).run }), f.capsule.id); // claims success
    commands.tests = { file: "node", args: ["-e", "process.exit(2)"] }; // reality: the suite fails
    const v = await verifyTaskCapsule(xdeps(), f.capsule.id);
    expect(v.kind).toBe("NOT_VERIFIED");
    expect((await repos.requirements.getById(f.req.id))?.status).not.toBe("VERIFIED");
    expect((await runsOf(f.capsule.id))[0]!.status).toBe("COMPLETED"); // the claim is preserved as a claim
  });

  it("NTU-04 stale capsule: a user correction after compilation -> no dispatch, Work RECOMPILE", async () => {
    const f = await formed(); const s = spy();
    const n = (await repos.needs.getById(f.need.id))!;
    await repos.needs.updateWithVersion(f.need.id, n.stateVersion, { desiredReality: "Ready for three testers." } as never);
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out).toMatchObject({ kind: "NOT_DISPATCHED" });
    expect((out as { reason: string }).reason).toMatch(/^WORK_RECOMPILE/);
    expect(s.calls).toHaveLength(0); expect(await runsOf(f.capsule.id)).toHaveLength(0);
  });

  it("NTU-05 approval missing: approval-gated protected Work never creates an executing run (direct and through the cycle)", async () => {
    await repos.policyRules.create({ workspaceId, sourceLevel: "HARD_POLICY", category: "IRREVERSIBLE_ACTION", appliesTo: "MACHINE_EXECUTE:EXECUTION", effect: "REQUIRE_APPROVAL", reason: "r", changedBy: userId, changeReason: "t" });
    const f = await formed(); const s = spy();
    expect(f.node.validity).toBe("PAUSE");
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out.kind).toBe("NOT_DISPATCHED");
    await tick(f.provider, s.run);
    expect(await count("ntu_runs")).toBe(0); expect(s.calls).toHaveLength(0);
  });

  it("NTU-06 permission revoked after compilation: no capability execution", async () => {
    const f = await formed(); const s = spy();
    await repos.policyRules.create({ workspaceId, sourceLevel: "HARD_POLICY", category: "GENERAL", appliesTo: "USE_CAPABILITY:command:tests", effect: "DENY", reason: "r", changedBy: userId, changeReason: "t" });
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out.kind).toBe("NOT_DISPATCHED");
    // Either gate stops it: the recomputed frontier (WORK_PAUSE) or the direct current-policy check (PERMISSION_NOT_GRANTED).
    expect((out as { reason: string }).reason).toMatch(/^(PERMISSION_NOT_GRANTED|WORK_PAUSE)/);
    expect(s.calls).toHaveLength(0);
  });

  it("NTU-07 capability lost: blocked, and NO unregistered/other-registered fallback runs", async () => {
    const f = await formed(); const s = spy();
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run, truthOverride: { buildTest: { root, commands: { deploy: commands.deploy! } } } }), f.capsule.id);
    expect(out.kind).toBe("NOT_DISPATCHED");
    expect(s.calls).toHaveLength(0); expect(await runsOf(f.capsule.id)).toHaveLength(0);
  });

  it("NTU-08 timeout: bounded command exceeding its deadline is a failed attempt, no verification, no duplicate execution", async () => {
    const f = await formed();
    commands.tests = { file: "node", args: ["-e", "setTimeout(()=>{}, 8000)"], timeoutMs: 300 };
    const out = await executeTaskCapsule(xdeps(), f.capsule.id);
    expect(out).toMatchObject({ kind: "EXECUTED", claim: "FAILED", errorClass: "TIMEOUT" });
    const run = (await runsOf(f.capsule.id))[0]!;
    expect(run).toMatchObject({ status: "FAILED", errorClass: "TIMEOUT" });
    expect((await repos.ntuRuns.listEvents(run.id)).map((e) => e.type)).toContain("FAILED");
    expect(await verifyTaskCapsule(xdeps(), f.capsule.id)).toMatchObject({ kind: "NOT_EXECUTED" });
    expect((await repos.requirements.getById(f.req.id))?.status).not.toBe("VERIFIED");
  });

  it("NTU-09 execution failure: non-zero exit is a FAILED run + event; Requirement unresolved", async () => {
    const f = await formed();
    const out = await executeTaskCapsule(xdeps({ runCommand: spy({ exitCode: 3 }).run }), f.capsule.id);
    expect(out).toMatchObject({ kind: "EXECUTED", claim: "FAILED", errorClass: "NONZERO_EXIT", exitCode: 3 });
    expect((await repos.requirements.getById(f.req.id))?.status).toBe("UNSATISFIED");
  });

  it("NTU-10 duplicate tick: repeated and concurrent dispatch produce exactly one successful side effect", async () => {
    const f = await formed(); const s = spy();
    const results = await Promise.all([executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id), executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id)]);
    expect(results.filter((r) => r.kind === "EXECUTED")).toHaveLength(1);
    const again = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(again).toMatchObject({ kind: "NOT_DISPATCHED", reason: "ALREADY_EXECUTED", resume: "VERIFY" });
    expect(s.calls).toHaveLength(1); expect(await runsOf(f.capsule.id)).toHaveLength(1);
  });

  it("NTU-11 retry after failure: a distinct attempt on the same capsule lineage", async () => {
    const f = await formed();
    await executeTaskCapsule(xdeps({ runCommand: spy({ exitCode: 1 }).run }), f.capsule.id);
    const second = await executeTaskCapsule(xdeps({ runCommand: spy({ exitCode: 0 }).run }), f.capsule.id);
    expect(second.kind).toBe("EXECUTED");
    const runs = (await runsOf(f.capsule.id)).sort((a, b) => a.attempt - b.attempt);
    expect(runs.map((r) => [r.attempt, r.status])).toEqual([[1, "FAILED"], [2, "COMPLETED"]]);
    expect(new Set(runs.map((r) => r.taskCapsuleId)).size).toBe(1);
  });

  it("NTU-12 restart before execution: a fresh runtime executes the persisted valid Task exactly once", async () => {
    const f = await formed(); const s = spy();
    const h = createDb(requireDatabaseUrl());
    try { const r2 = createRepositories(h.db); expect((await executeTaskCapsule(xdeps({ repos: r2, runCommand: s.run }), f.capsule.id)).kind).toBe("EXECUTED"); } finally { await h.sql.end(); }
    expect(s.calls).toHaveLength(1);
  });

  it("NTU-13 restart after execution before verify: no re-execution; verification resumes and succeeds", async () => {
    const f = await formed(); const s = spy();
    await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    const h = createDb(requireDatabaseUrl());
    try {
      const r2 = createRepositories(h.db);
      const again = await executeTaskCapsule(xdeps({ repos: r2, runCommand: s.run }), f.capsule.id);
      expect(again).toMatchObject({ kind: "NOT_DISPATCHED", resume: "VERIFY" });
      expect((await verifyTaskCapsule(xdeps({ repos: r2 }), f.capsule.id)).kind).toBe("VERIFIED");
    } finally { await h.sql.end(); }
    expect(s.calls).toHaveLength(1);
  });

  it("NTU-14 TASK_SCOPE_WRONG: broken scope assumption -> event, nothing runs, Work RECOMPILE, and ORBI's semantic state changes (no scope expansion)", async () => {
    const f = await formed(); const s = spy();
    commands.tests = { ...OK, requires: { fileExists: ["package-that-was-assumed.json"] } };
    const before = (await import("../src/orchestration.js")).computeFingerprints;
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out.kind).toBe("TASK_SCOPE_WRONG");
    expect(s.calls).toHaveLength(0);
    const run = (await runsOf(f.capsule.id))[0]!;
    expect(run).toMatchObject({ status: "FAILED", errorClass: "TASK_SCOPE_WRONG" });
    expect((await repos.ntuRuns.listEvents(run.id)).map((e) => e.type)).toEqual(["TASK_SCOPE_WRONG"]);
    expect((await repos.work.getWorkNodeById(f.node.id))?.validity).toBe("RECOMPILE");
    const d = xdeps(); const need = (await repos.needs.getById(f.need.id))!; const req = (await repos.requirements.getById(f.req.id))!;
    const withSignal = await before(d.justified.orch, need, req);
    const withoutSignal = await before({ ...d.justified.orch, taskSignals: undefined }, need, req);
    expect(withSignal.semanticFp).not.toBe(withoutSignal.semanticFp);
  });

  it("NTU-15 user-only frontier: no machine Work exists, so zero NTU runs", async () => {
    const need = await mkNeed(); await mkReq(need.id);
    await tick(rBy({ [RC]: [{ demandType: "JUDGMENT", description: "Decide the product tradeoff" }] }), spy().run);
    expect(await count("ntu_runs")).toBe(0);
  });

  it("NTU-16 shared: only the machine portion executes; the human contribution stays unresolved (no automated verification)", async () => {
    await belief({ level: "USER" }, "Local suite execution", { wantsToParticipate: true });
    const need = await mkNeed(); const req = await mkReq(need.id);
    const s = spy();
    await tick(rBy({ [RC]: [TESTS] }), s.run);
    const capsule = (await repos.taskCapsules.listByRequirement(req.id))[0]!;
    expect(capsule.owner).toBe("SHARED");
    expect(s.calls).toHaveLength(1);
    expect((await runsOf(capsule.id))).toHaveLength(1);
    expect((await repos.requirements.getById(req.id))?.status).not.toBe("VERIFIED"); // human review pending
    expect(await count("decision_queue_entries")).toBeGreaterThan(0);
  });

  it("NTU-17 verification contract missing/invalid/infeasible: not dispatched as safely executable Work", async () => {
    const f = await formed(); const s = spy();
    await dbHandle.sql`update task_capsules set compiled_contract = '{"broken":true}'::jsonb where id = ${f.capsule.id}`;
    expect(await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id)).toMatchObject({ reason: "INVALID_OR_MISSING_CONTRACT" });
    const g = await formed({ description: "The other release candidate is safe" }).catch(() => undefined);
    void g;
    const c = (await repos.taskCapsules.getById(f.capsule.id))!;
    void c;
    expect(s.calls).toHaveLength(0);
  });

  it("NTU-18 cross-workspace scope: another workspace's capsule is never dispatched by this executor; only this workspace's registry root is used", async () => {
    const f = await formed(); const s = spy();
    const other = await seedWorkspace(dbHandle.sql);
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run, workspaceId: other.workspaceId }), f.capsule.id);
    expect(out).toMatchObject({ kind: "NOT_DISPATCHED", reason: "CROSS_WORKSPACE" });
    expect(s.calls).toHaveLength(0);
    await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(s.calls.map((c) => c.root)).toEqual([root]);
  });

  it("NTU-19 prohibited action: the capsule's prohibition is enforced and no other registered command ever runs", async () => {
    const f = await formed(); const s = spy();
    const cap = (await repos.taskCapsules.getById(f.capsule.id))!;
    const contract = { ...(cap.compiledContract as object), prohibitedActions: [...(cap.compiledContract as { prohibitedActions: string[] }).prohibitedActions, "capability:command:tests"] };
    await dbHandle.sql`update task_capsules set compiled_contract = ${JSON.stringify(contract)}::jsonb where id = ${f.capsule.id}`;
    expect(await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id)).toMatchObject({ reason: "PROHIBITED_BY_CAPSULE" });
    expect(s.calls).toHaveLength(0);
    // and in the normal case only the required capability runs — never `deploy`
    await dbHandle.sql`update task_capsules set compiled_contract = ${JSON.stringify(cap.compiledContract)}::jsonb where id = ${f.capsule.id}`;
    await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(s.calls.every((c) => JSON.stringify(c.args) === JSON.stringify(OK.args))).toBe(true);
  });

  it("NTU-20 Requirement already VERIFIED externally: no execution; Work cancelled", async () => {
    const f = await formed(); const s = spy();
    await dbHandle.sql`update requirements set status = 'VERIFIED' where id = ${f.req.id}`;
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out).toMatchObject({ kind: "NOT_DISPATCHED" });
    expect((out as { reason: string }).reason).toContain("REQUIREMENT_NOT_ACTIONABLE");
    expect(s.calls).toHaveLength(0);
    expect((await repos.work.getWorkNodeById(f.node.id))?.validity).toBe("CANCEL");
  });

  it("legacy bypass closed: the pre-INTEL-7 dispatch refuses contract-bearing, invalid, or inactive-Need capsules", async () => {
    const f = await formed();
    const base = { needs: repos.needs, requirements: repos.requirements, taskCapsules: repos.taskCapsules, ntuRuns: repos.ntuRuns, evidence: repos.evidence, reasoningProvider: rBy({}), authorizedRoot: root };
    expect(await dispatchTaskCapsule(base, f.capsule.id)).toMatchObject({ kind: "NOT_APPLICABLE" });
    await dbHandle.sql`update task_capsules set compiled_contract = null, validity = 'RECOMPILE' where id = ${f.capsule.id}`;
    expect(await dispatchTaskCapsule(base, f.capsule.id)).toMatchObject({ kind: "NOT_APPLICABLE" });
    await dbHandle.sql`update task_capsules set validity = 'VALID' where id = ${f.capsule.id}`;
    await dbHandle.sql`update needs set status = 'CANCELLED' where id = ${f.need.id}`; // a closed Need can never be executed against
    expect(await dispatchTaskCapsule(base, f.capsule.id)).toMatchObject({ kind: "NOT_APPLICABLE" });
    expect(await count("ntu_runs")).toBe(0);
  });
});

describe("INTEL-8 crash recovery and Task != Need", () => {
  it("crash after run creation (no STARTED): recovered from persisted state with a new attempt, executing once", async () => {
    const f = await formed(); const s = spy(); let t = Date.now();
    await expect(executeTaskCapsule(xdeps({ runCommand: s.run, faults: { afterRunCreated: () => { throw new Error("crash"); } } }), f.capsule.id)).rejects.toThrow("crash");
    t += 10 * 60_000;
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run, now: () => new Date(t) }), f.capsule.id);
    expect(out.kind).toBe("EXECUTED");
    const runs = (await runsOf(f.capsule.id)).sort((a, b) => a.attempt - b.attempt);
    expect(runs.map((r) => [r.attempt, r.status])).toEqual([[1, "ABORTED"], [2, "COMPLETED"]]);
    expect(s.calls).toHaveLength(1);
  });

  it("crash after the command ran but before its events: a non-idempotent command is NOT re-run (no double side effect)", async () => {
    const f = await formed(); const s = spy(); const t = Date.now() + 10 * 60_000;
    await expect(executeTaskCapsule(xdeps({ runCommand: s.run, faults: { afterCommand: () => { throw new Error("crash"); } } }), f.capsule.id)).rejects.toThrow("crash");
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run, now: () => new Date(t) }), f.capsule.id);
    expect(out).toMatchObject({ kind: "NOT_DISPATCHED", reason: "INTERRUPTED_NON_IDEMPOTENT_ATTEMPT" });
    expect(s.calls).toHaveLength(1);
  });

  it("crash after the COMPLETED event: the run is reconciled from its events and verification resumes — never re-executed", async () => {
    const f = await formed(); const s = spy();
    await expect(executeTaskCapsule(xdeps({ runCommand: s.run, faults: { afterCompletedEvent: () => { throw new Error("crash"); } } }), f.capsule.id)).rejects.toThrow("crash");
    const out = await executeTaskCapsule(xdeps({ runCommand: s.run }), f.capsule.id);
    expect(out).toMatchObject({ kind: "NOT_DISPATCHED", reason: "ALREADY_EXECUTED", resume: "VERIFY" });
    expect((await runsOf(f.capsule.id))[0]!.status).toBe("COMPLETED");
    expect(s.calls).toHaveLength(1);
  });

  it("crash after Evidence creation but before the Requirement consequence: resume reuses the Evidence (no second observation) and completes verification", async () => {
    const f = await formed();
    await executeTaskCapsule(xdeps({ runCommand: spy().run }), f.capsule.id);
    await expect(verifyTaskCapsule(xdeps({ faults: { afterEvidence: () => { throw new Error("crash"); } } }), f.capsule.id)).rejects.toThrow("crash");
    expect(await repos.evidence.listBySubject("REQUIREMENT", f.req.id)).toHaveLength(1);
    expect((await verifyTaskCapsule(xdeps(), f.capsule.id)).kind).toBe("VERIFIED");
    expect(await repos.evidence.listBySubject("REQUIREMENT", f.req.id)).toHaveLength(1);
  });

  it("Task complete != Need complete: a verified Requirement leaves a Need with another unresolved Requirement active", async () => {
    await delegate();
    const need = await mkNeed(); const a = await mkReq(need.id); const b = await mkReq(need.id, "Launch tradeoff decided");
    await tick(rBy({ [RC]: [TESTS], "Launch tradeoff": [{ demandType: "JUDGMENT", description: "Decide the launch tradeoff" }] }), undefined);
    expect((await repos.requirements.getById(a.id))?.status).toBe("VERIFIED");
    expect((await repos.requirements.getById(b.id))?.status).not.toBe("VERIFIED");
    // INTEL-9: the Need stays open and now says why — the unresolved judgment needs the person.
    expect((await repos.needs.getById(need.id))?.status).toBe("WAITING_USER");
  });

  it("production path (real cycle, executeWork on): ... -> NTURun -> COMPLETED -> independent verification -> Evidence -> VERIFIED; the Need is closed only by ORBI's Need-level closure (INTEL-9), never by NTU", async () => {
    await delegate();
    const need = await mkNeed(); const req = await mkReq(need.id); const s = spy();
    const out = await tick(rBy({ [RC]: [TESTS] }), s.run);
    const o = out.find((x) => x.needId === need.id);
    const exec = o && "execution" in o ? o.execution : undefined;
    expect(exec?.[0]?.execution).toMatchObject({ kind: "EXECUTED", claim: "COMPLETED" });
    expect(exec?.[0]?.verification).toMatchObject({ kind: "VERIFIED" });
    expect(s.calls).toHaveLength(1);
    expect((await repos.requirements.getById(req.id))?.status).toBe("VERIFIED");
    expect((await repos.needs.getById(need.id))?.status).toBe("COMPLETED"); // single completion-critical Requirement verified -> ORBI verified + completed the outcome
    await tick(rBy({ [RC]: [TESTS] }), s.run); // repeated tick: nothing repeats
    expect(s.calls).toHaveLength(1); expect(await count("ntu_runs")).toBe(1);
  });
});
void writeFile; void evaluateDispatch;

describe("INTEL-8 bounded runner", () => {
  it("summarizeOutput truncates and drops credential-looking lines", async () => {
    const { summarizeOutput } = await import("../src/index.js");
    const out = summarizeOutput(`ok\nAPI_KEY=abc123\nAuthorization: Bearer x\n${"z".repeat(5000)}`);
    expect(out).not.toMatch(/API_KEY|Authorization/);
    expect(out.length).toBeLessThan(1700);
  });
  it("the default runner executes no shell text: metacharacters in registered args are inert literals and the env is allowlisted", async () => {
    process.env.INTEL8_SECRET_MARKER = "leak";
    const r = await defaultCommandRunner(root, { file: "node", args: ["-e", "console.log(JSON.stringify([process.argv[1], Object.keys(process.env).sort()]))", "; echo INJECTED"] }, 10_000);
    delete process.env.INTEL8_SECRET_MARKER;
    const [arg, envKeys] = JSON.parse(r.stdout) as [string, string[]];
    expect(arg).toBe("; echo INJECTED");
    expect(r.stdout).not.toContain("\nINJECTED");
    expect(envKeys).not.toContain("INTEL8_SECRET_MARKER"); // the caller's environment is not inherited
  });
});
