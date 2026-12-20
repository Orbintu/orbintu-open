import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb, createRepositories, type Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { deriveFromExplicitCorrection, submitCapabilityBeliefCandidate, toCapabilityBeliefDraft } from "@orbintu/orbi-core";
import { listRecentOutcomes, parseTruthRegistry, respondToWorkApproval } from "@orbintu/runtime";
import { startPortfolioCycleLoop } from "../src/portfolio-cycle-loop.js";
import { startWakeLoop } from "../src/wake-loop.js";

/**
 * INTEL-9 — the normal worker loops close, hold and wake Needs from
 * canonical state. Only against orbintu_test. Mechanism proof only.
 */
const databaseUrl = process.env.DATABASE_URL;
const enabled = !!databaseUrl && /^\/orbintu_test/.test(new URL(databaseUrl).pathname);
const suite = enabled ? describe : describe.skip;
let sql: postgres.Sql;
let repos: Repositories;
let workspaceId: string;
let userId: string;
let root: string;

beforeAll(async () => {
  if (!enabled) return;
  sql = postgres(databaseUrl!, { max: 4, onnotice: () => {} });
  await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL("../../../packages/db/drizzle", import.meta.url)) });
  repos = createRepositories(createDb(databaseUrl!).db);
  root = await mkdtemp(path.join(os.tmpdir(), "intel9w-"));
});
afterAll(async () => { if (enabled) await sql.end(); });
beforeEach(async () => {
  if (!enabled) return;
  await sql`TRUNCATE TABLE ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence, demand_atoms, requirements, needs, events, projects, goals, workspaces, users RESTART IDENTITY CASCADE`;
  const [u] = await sql<{ id: string }[]>`INSERT INTO users (email) VALUES (${`${Date.now()}@example.test`}) RETURNING id`;
  const [w] = await sql<{ id: string }[]>`INSERT INTO workspaces (owner_user_id, name) VALUES (${u!.id}, 'W') RETURNING id`;
  workspaceId = w!.id; userId = u!.id;
});

const RC = "The release candidate is safe for testers";
const stubR: ReasoningProvider = { name: "stub-r", async reason() { return { content: JSON.stringify({ kind: "UNDERSTANDING", summary: "s", demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "EXECUTION", description: "Run the bounded local test suite" }] }) }; } };
const registry = () => parseTruthRegistry({ workspaces: { [workspaceId]: { root, commands: { tests: { file: "node", args: ["-e", "process.exit(0)"] } }, entries: [{ id: "tests", kind: "TEST", scope: "tests", matches: ["local test suite"] }] } } });
const delegate = async () => {
  const draft = toCapabilityBeliefDraft(deriveFromExplicitCorrection({ workspaceId, targetType: "CAPABILITY_BELIEF", proposedChange: "x", scope: { level: "USER" }, correctionRef: "99999999-9999-4999-8999-999999999999" }), { capability: "Local suite execution", scope: { level: "USER" }, wantsToDelegate: true, executes: true });
  await submitCapabilityBeliefCandidate({ learningCandidates: repos.learningCandidates }, draft);
};
const run = async (ms: number, opts: { executeWork?: boolean; allowHostExecution?: boolean } = { executeWork: true, allowHostExecution: true /* legacy INTEL-8 host mode, explicitly opted into */ }) => {
  const handle = startPortfolioCycleLoop(repos, 60, stubR, undefined, registry(), opts);
  await new Promise((r) => setTimeout(r, ms));
  handle.stop();
  await new Promise((r) => setTimeout(r, 300));
};
const events = async (type: string) => (await repos.events.listByWorkspace(workspaceId)).filter((e) => e.type === type);

suite("INTEL-9 worker -> Need outcome closure, approval, wake", () => {
  it("the loop takes a persisted Need to a verified outcome and closes it exactly once across repeated ticks; Recent Outcomes shows the semantic outcome", async () => {
    await delegate();
    const need = await repos.needs.create({ workspaceId, title: "Get ORBINTU ready for five trusted testers.", desiredReality: "Ready for five trusted testers.", status: "UNDERSTANDING" });
    const req = await repos.requirements.create({ needId: need.id, description: RC, status: "UNSATISFIED" });
    await run(1500);
    expect((await repos.requirements.getById(req.id))?.status).toBe("VERIFIED");
    expect((await repos.needs.getById(need.id))?.status).toBe("COMPLETED");
    expect(await events("NEED_OUTCOME_VERIFIED")).toHaveLength(1);
    expect(await events("NEED_OUTCOME_COMPLETED")).toHaveLength(1);
    const capsule = (await repos.taskCapsules.listByRequirement(req.id))[0]!;
    expect(await repos.ntuRuns.listByTaskCapsule(capsule.id)).toHaveLength(1);
    const outcomes = await listRecentOutcomes({ needs: repos.needs, events: repos.events }, workspaceId);
    expect(outcomes).toHaveLength(1); expect(outcomes[0]!.summary).toContain("Ready for five trusted testers");
  });

  it("approval-required Work waits for the person (zero runs across ticks); an explicit approval lets a LATER worker tick execute once and close the Need", async () => {
    await delegate();
    await repos.policyRules.create({ workspaceId, sourceLevel: "HARD_POLICY", category: "IRREVERSIBLE_ACTION", appliesTo: "MACHINE_EXECUTE:EXECUTION", effect: "REQUIRE_APPROVAL", reason: "r", changedBy: userId, changeReason: "t" });
    const need = await repos.needs.create({ workspaceId, title: "Get ORBINTU ready for five trusted testers.", status: "UNDERSTANDING" });
    const req = await repos.requirements.create({ needId: need.id, description: RC, status: "UNSATISFIED" });
    await run(1200);
    expect(await sql`select count(*)::int as c from ntu_runs`).toMatchObject([{ c: 0 }]);
    expect((await repos.needs.getById(need.id))?.status).toBe("WAITING_USER");
    const pending = await repos.approvalRequests.listByNeed(need.id);
    expect(pending).toHaveLength(1);
    const out = await respondToWorkApproval({ approvalRequests: repos.approvalRequests, decisionResponses: repos.decisionResponses, executionGrants: repos.executionGrants, decisionQueue: repos.decisionQueue, taskCapsules: repos.taskCapsules, work: repos.work }, { approvalRequestId: pending[0]!.id, kind: "APPROVE", respondedBy: userId });
    expect(out.kind).toBe("GRANTED");
    await run(1500);
    expect(await sql`select count(*)::int as c from ntu_runs`).toMatchObject([{ c: 1 }]);
    expect((await repos.requirements.getById(req.id))?.status).toBe("VERIFIED");
    expect((await repos.needs.getById(need.id))?.status).toBe("COMPLETED");
  });

  it("the wake loop returns a Need to O when its time wait comes due (nothing else unresolved)", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Follow up with the vendor", status: "WAITING_INFORMATION" });
    await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "check back", wakeAt: new Date(Date.now() - 1000) });
    const handle = startWakeLoop(repos, 50);
    await new Promise((r) => setTimeout(r, 600));
    handle.stop();
    expect((await repos.needs.getById(need.id))?.status).toBe("UNDERSTANDING");
  });
});
