import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import {
  applyTruthConsequence, assessTruth, createPlannedInformationProvider, ingestObservation, ingestUserDeclaration, observeBuildTest, observeFile, observeRepository,
  planSource, runPortfolioCycle, type AvailableSources, type InformationDemand,
} from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/** INTEL-3 permanent scenarios I-01..I-10 against real Postgres (orbintu_test) and a real temp git repo. Mechanism proof only — not truth-selection quality in general. */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;
let root: string;

beforeAll(async () => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
  root = await mkdtemp(path.join(os.tmpdir(), "intel3-"));
  const { execFileSync } = await import("node:child_process");
  const git = (...a: string[]) => execFileSync("git", a, { cwd: root });
  git("init", "-q"); git("config", "user.email", "t@example.test"); git("config", "user.name", "t");
  await writeFile(path.join(root, "README.md"), "hello");
  await writeFile(path.join(root, "ARCHITECTURE.md"), "Design: the service will cache responses.");
  git("add", "."); git("commit", "-q", "-m", "init");
});
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; userId = s.userId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

const available = (): AvailableSources => ({
  repository: { root },
  file: { root },
  buildTest: { root, commands: { "build-ok": { file: "node", args: ["-e", "process.exit(0)"] }, "tests-fail": { file: "node", args: ["-e", "process.exit(3)"] } } },
});

async function req(description = "Build passes") {
  const need = await repos.needs.create({ workspaceId, title: "Truth need", status: "UNDERSTANDING" });
  return repos.requirements.create({ needId: need.id, description, status: "UNSATISFIED" });
}
const demand = (requirementId: string, over: Partial<InformationDemand> = {}): InformationDemand => ({ requirementId, question: "q", kind: "BUILD", requiresCurrentState: true, scope: "build-ok", ...over });
const deps = () => ({ evidence: repos.evidence });

describe("INTEL-3 truth chain", () => {
  it("I-01 build: observed exit 0 is ingested with provenance and verifies the Requirement via SYSTEM_VALIDATION", async () => {
    const r = await req(); const d = demand(r.id);
    const plan = planSource(d, available()); expect(plan.kind).toBe("SELECTED_SOURCE");
    const obs = await observeBuildTest(available().buildTest!, "build-ok");
    expect(JSON.parse(obs.content)).toMatchObject({ scope: "build-ok", exitCode: 0 });
    const { row } = await ingestObservation(deps(), workspaceId, r.id, obs);
    expect(row.type).toBe("DIRECTLY_OBSERVED"); expect(row.provenanceSource).toBe("SYSTEM");
    const rows = await repos.evidence.listBySubject("REQUIREMENT", r.id);
    const verdict = assessTruth(d, rows);
    expect(verdict.state).toBe("OBSERVED_SUPPORTS");
    const out = await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, r, verdict);
    expect(out).toEqual({ action: "VERIFIED", status: "VERIFIED" });
  });

  it("I-02 tests: a failing command contradicts and never verifies", async () => {
    const r = await req("Tests pass"); const d = demand(r.id, { kind: "TEST", scope: "tests-fail" });
    const obs = await observeBuildTest(available().buildTest!, "tests-fail");
    expect(obs.outcome?.exitCode).toBe(3);
    await ingestObservation(deps(), workspaceId, r.id, obs);
    const verdict = assessTruth(d, await repos.evidence.listBySubject("REQUIREMENT", r.id));
    expect(verdict.state).toBe("OBSERVED_CONTRADICTS");
    expect((await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, r, verdict)).action).toBe("NONE");
    expect((await repos.requirements.getById(r.id))?.status).toBe("UNSATISFIED");
  });

  it("I-03 user declaration stays USER_DECLARED and never verifies on its own", async () => {
    const r = await req(); const d = demand(r.id, { requiresCurrentState: false });
    await ingestUserDeclaration(deps(), workspaceId, r.id, userId, "The build passes, trust me.");
    const verdict = assessTruth(d, await repos.evidence.listBySubject("REQUIREMENT", r.id));
    expect(verdict.state).toBe("USER_DECLARED");
    expect((await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, r, verdict)).action).toBe("NONE");
    expect((await repos.requirements.getById(r.id))?.status).toBe("UNSATISFIED");
  });

  it("I-04 file: existence is recorded as a fact about the file; a FILE observation cannot verify (needs SYSTEM provenance)", async () => {
    const r = await req("README exists"); const d = demand(r.id, { kind: "FILE_CONTENT", scope: "README.md" });
    expect(planSource(d, available())).toMatchObject({ kind: "SELECTED_SOURCE", source: "FILE" });
    const obs = await observeFile(root, "README.md");
    expect(obs.proposition).toContain("exists");
    await ingestObservation(deps(), workspaceId, r.id, obs);
    const verdict = assessTruth(d, await repos.evidence.listBySubject("REQUIREMENT", r.id));
    expect(verdict.state).toBe("OBSERVED_SUPPORTS");
    expect((await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, r, verdict)).action).toBe("NONE");
  });

  it("I-05 stale: old evidence for a current-state demand is STALE and reopens a VERIFIED Requirement", async () => {
    const r = await req(); const d = demand(r.id);
    const old = await observeBuildTest(available().buildTest!, "build-ok", () => new Date(Date.now() - 3 * 24 * 3600 * 1000));
    await ingestObservation(deps(), workspaceId, r.id, old);
    await repos.requirements.updateWithVersion(r.id, r.stateVersion, { status: "SATISFIED_UNVERIFIED" } as never).catch(() => undefined);
    const rows = await repos.evidence.listBySubject("REQUIREMENT", r.id);
    const verdict = assessTruth(d, rows);
    expect(verdict.state).toBe("STALE");
    const fresh = (await repos.requirements.getById(r.id))!;
    if (fresh.status !== "SATISFIED_UNVERIFIED") return expect.fail(`setup: status ${fresh.status}`);
    expect(await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, fresh, verdict)).toEqual({ action: "REOPENED", status: "PARTIAL" });
  });

  it("I-06 conflict: fresh observations of one scope with differing exit codes are CONFLICTED and change nothing", async () => {
    const r = await req(); const d = demand(r.id);
    await ingestObservation(deps(), workspaceId, r.id, await observeBuildTest(available().buildTest!, "build-ok"));
    await ingestObservation(deps(), workspaceId, r.id, { ...(await observeBuildTest({ ...available().buildTest!, commands: { "build-ok": { file: "node", args: ["-e", "process.exit(1)"] } } }, "build-ok")) });
    const verdict = assessTruth(d, await repos.evidence.listBySubject("REQUIREMENT", r.id));
    expect(verdict.state).toBe("CONFLICTED");
    expect((await applyTruthConsequence({ evidence: repos.evidence, requirements: repos.requirements }, r, verdict)).action).toBe("NONE");
  });

  it("I-07 no source: unconfigured sources give NO_AVAILABLE_SOURCE; user-only knowledge gives USER_INFORMATION_REQUIRED; UNKNOWN is preserved", async () => {
    const r = await req();
    expect(planSource(demand(r.id), {}).kind).toBe("NO_AVAILABLE_SOURCE");
    expect(planSource(demand(r.id, { kind: "USER_KNOWLEDGE" }), available()).kind).toBe("USER_INFORMATION_REQUIRED");
    expect(assessTruth(demand(r.id), []).state).toBe("UNKNOWN");
  });

  it("I-08 freshness: a historical build observation cannot satisfy a current-state demand, but can a non-current one", async () => {
    const r = await req();
    const old = await observeBuildTest(available().buildTest!, "build-ok", () => new Date(Date.now() - 5 * 24 * 3600 * 1000));
    await ingestObservation(deps(), workspaceId, r.id, old);
    const rows = await repos.evidence.listBySubject("REQUIREMENT", r.id);
    expect(assessTruth(demand(r.id, { requiresCurrentState: true }), rows).state).toBe("STALE");
    expect(assessTruth(demand(r.id, { requiresCurrentState: false }), rows).state).toBe("OBSERVED_SUPPORTS");
  });

  it("I-09 wrong source: an architecture doc is readable as DESIGN_INTENT but can never establish PRODUCTION_BEHAVIOR", async () => {
    const r = await req("Service caches responses in production");
    expect(planSource(demand(r.id, { kind: "DESIGN_INTENT", scope: "ARCHITECTURE.md" }), available()).kind).toBe("SELECTED_SOURCE");
    const wrong = planSource(demand(r.id, { kind: "PRODUCTION_BEHAVIOR", scope: "ARCHITECTURE.md" }), available());
    expect(wrong.kind).toBe("NO_AVAILABLE_SOURCE");
  });

  it("I-10 restart: evidence, provenance and verdict survive a fresh DB connection", async () => {
    const r = await req(); const d = demand(r.id);
    await ingestObservation(deps(), workspaceId, r.id, await observeBuildTest(available().buildTest!, "build-ok"));
    const second = createDb(requireDatabaseUrl());
    try {
      const rows = await createRepositories(second.db).evidence.listBySubject("REQUIREMENT", r.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.provenanceSource).toBe("SYSTEM");
      expect(assessTruth(d, rows).state).toBe("OBSERVED_SUPPORTS");
    } finally { await second.sql.end(); }
  });

  it("repository adapter observes real git state with provenance", async () => {
    const obs = await observeRepository(root);
    expect(obs.proposition).toMatch(/HEAD is [0-9a-f]{40} on .* working tree is clean/);
  });

  it("retry safety: ingesting the same observation twice creates one Evidence row", async () => {
    const r = await req();
    const obs = await observeBuildTest(available().buildTest!, "build-ok");
    const a = await ingestObservation(deps(), workspaceId, r.id, obs);
    const b = await ingestObservation(deps(), workspaceId, r.id, obs);
    expect(a.created).toBe(true); expect(b.created).toBe(false); expect(b.row.id).toBe(a.row.id);
    expect(await repos.evidence.listBySubject("REQUIREMENT", r.id)).toHaveLength(1);
  });

  it("planned provider: a non-selected plan is reported honestly and writes no Evidence", async () => {
    const r = await req();
    const provider = createPlannedInformationProvider({ ...deps(), workspaceId, demand: demand(r.id, { kind: "PRODUCTION_BEHAVIOR" }), available: available() });
    const out = await provider.gather({ description: "x", context: {} });
    expect(out.content).toContain("NO_AVAILABLE_SOURCE");
    expect(await repos.evidence.listBySubject("REQUIREMENT", r.id)).toHaveLength(0);
  });

  it("O_RUN_I: O's own scheduler selects RUN_I and the planned source produces real Evidence for the target Requirement", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Confirm the build passes", status: "UNDERSTANDING" });
    const r = await repos.requirements.create({ needId: need.id, description: "Build passes", status: "UNSATISFIED" });
    const provider: ReasoningProvider = { name: "stub", async reason() { return { content: JSON.stringify({ kind: "UNDERSTANDING", summary: "n/a" }) }; } };
    await runPortfolioCycle({
      needs: repos.needs, goals: repos.goals, projects: repos.projects, decisionQueue: repos.decisionQueue, requirements: repos.requirements,
      evidence: repos.evidence, work: repos.work, taskCapsules: repos.taskCapsules, ntuRuns: repos.ntuRuns, openLoops: repos.openLoops,
      skills: repos.skills, resources: repos.resources, capabilities: repos.capabilities, responsibilities: repos.responsibilities, waitConditions: repos.waitConditions,
      reasoningProvider: provider, truthSources: { available: available(), demands: { [r.id]: demand(r.id) } },
    }, workspaceId);
    const rows = await repos.evidence.listBySubject("REQUIREMENT", r.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.provenanceSource).toBe("SYSTEM");
  });
});
