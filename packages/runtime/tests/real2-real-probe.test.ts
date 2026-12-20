import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { DEFAULT_PROVENANCE } from "@orbintu/orbi-core";
import { OBSERVATION_INVOCATION_EVENT, buildRealityReport, recordRealityRun, runReal2Experiment, verifyRuntimeObservedEvidence, type Real2ExperimentResult, type RealityDeps } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * REAL2-17/18 — the controlled experiment against the ACTUAL ORBINTU
 * repository (this checkout), not a fixture repository. Semantics are a
 * scripted R (fixture); resources, files, git state and observer commands are
 * real. Mechanism proof only: REALITY_LEVEL stays R0.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let result: Real2ExperimentResult;

beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

describe("REAL-2 real-resource probe on the actual ORBINTU repository", () => {
  it("REAL2-17/18: normal R->B->I path grounds every Requirement in real observations; no Work, no NTU", async () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot }).toString().trim();
    result = await runReal2Experiment(repos, { workspaceId, repoRoot });

    // Requirements came from the controlled R path (formation), not manual insertion.
    expect(result.requirementIds).toHaveLength(5);
    // Each Requirement is VERIFIED only through the normal mechanism, from a fresh runtime-observed direct observation.
    const verified = await Promise.all(result.requirementIds.map((id) => repos.requirements.getById(id)));
    expect(verified.map((r) => r?.status)).toEqual(Array(5).fill("VERIFIED"));
    for (const g of result.report) {
      expect(g.evidence.length).toBeGreaterThan(0);
      expect(g.evidence.every((e) => e.origin === "RUNTIME_OBSERVED")).toBe(true);
      expect(g.selected?.resourceId).toBeTruthy();
      expect(g.observations.every((o) => o.success)).toBe(true);
    }
    // The observed HEAD is the actual repository's HEAD.
    const repoEvidence = result.report.find((g) => g.description.includes("repository is accessible"))!.evidence[0]!;
    expect(repoEvidence.proposition).toContain(head);
    // Observation only: INFORMATION != EXECUTION.
    expect(result.counts).toMatchObject({ workNodes: 0, taskCapsules: 0, ntuRuns: 0, failedInvocations: 0 });
    // Every observation produced by a registered source is independently re-verifiable.
    const ids = result.report.flatMap((g) => g.evidence.map((e) => e.id));
    const v = await verifyRuntimeObservedEvidence({ events: repos.events, evidence: repos.evidence }, workspaceId, ids);
    expect(v.verifiedIds.sort()).toEqual([...ids].sort());
    const events = (await repos.events.listByWorkspace(workspaceId)).filter((e) => e.type === OBSERVATION_INVOCATION_EVENT);
    expect(events.length).toBe(result.counts.invocations);
    // The Reality report shows the grounded chain (origin, source, freshness) without exposing file contents, and the run stays R0 (fixture semantics).
    const rdeps: RealityDeps = { needs: repos.needs, requirements: repos.requirements, evidence: repos.evidence, decisionQueue: repos.decisionQueue, approvalRequests: repos.approvalRequests, executionGrants: repos.executionGrants, work: repos.work, taskCapsules: repos.taskCapsules, ntuRuns: repos.ntuRuns, events: repos.events, learningCandidates: repos.learningCandidates, openLoops: repos.openLoops, providerInvocations: repos.providerInvocations };
    const owner = (await repos.workspaces.getById(workspaceId))!.ownerUserId;
    await recordRealityRun(rdeps, { runId: "real2-probe", personId: owner, workspaceId, needId: result.needId, startedAt: new Date().toISOString(), provenance: { ...DEFAULT_PROVENANCE, evidence: "REAL_EXTERNAL_EVIDENCE" }, providerMode: "OFFLINE_CONTRACT", environmentClass: "TEST_DB", realEvidenceRefs: ids });
    const report = (await buildRealityReport(rdeps, workspaceId, "real2-probe"))!;
    expect(report).toContain("Grounded observation"); expect(report).toContain("origin RUNTIME_OBSERVED"); expect(report).toContain("B selected: source BUILD_TEST:typecheck-resources");
    expect(report).not.toMatch(/"version"|node_modules|TOKEN|password/i);
    console.log("REAL2_PROBE", JSON.stringify({ head, requirements: result.report.map((g) => ({ r: g.description, status: g.status, source: `${g.selected?.source}:${g.selected?.scope ?? ""}`, ev: g.evidence.map((e) => e.proposition.slice(0, 110)) })), counts: result.counts, resources: result.resourcesMaterialized }, null, 1));
  }, 600_000);
});
