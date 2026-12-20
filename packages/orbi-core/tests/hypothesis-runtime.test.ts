import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { ConcurrencyConflictError, NotFoundError, type Repositories } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { IllegalTransitionError, applyConfidenceRevision, invalidateHypothesis, supersedeHypothesis, reopenHypothesis } from "../src/index.js";
import type { ConfidenceRevision } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let needId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  workspaceId = (await seedWorkspace(dbHandle.sql)).workspaceId;
  needId = (await repos.needs.create({ workspaceId, title: "Diagnose the outage", status: "EXECUTING" })).id;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

function revision(overrides: Partial<ConfidenceRevision> = {}): ConfidenceRevision {
  return {
    kind: "CONFIDENCE_REVISION",
    targetId: "00000000-0000-4000-8000-000000000000",
    previousConfidence: 0.4,
    newConfidence: 0.4,
    reason: "test revision",
    evidenceRefs: [],
    ...overrides,
  };
}

/**
 * DEEPEN-01 — UncertaintyBench. Real, deterministic scenarios for the
 * real Hypothesis runtime (`applyConfidenceRevision`/
 * `invalidateHypothesis`/`supersedeHypothesis`/`reopenHypothesis`),
 * against real Postgres. Named cases mirror CORE-04's own list:
 * supporting/contradicting/conflicting/stale Evidence, correction,
 * hypothesis invalidation, competing hypotheses, a hypothesis-
 * preference change, and the honest limit on "downstream Work
 * becomes stale" (no real link between Hypothesis and Work exists —
 * see the final test in this file).
 */
describe("applyConfidenceRevision — UncertaintyBench", () => {
  it("UB-01 SUPPORTING_EVIDENCE: a revision raising confidence moves ACTIVE -> SUPPORTED and merges the new evidenceRef", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "The new deploy caused the outage", confidence: 0.4, provenance: "R" });
    const evidenceId = "11111111-1111-4111-8111-111111111111";

    const result = await applyConfidenceRevision(
      repos.hypotheses,
      revision({ targetId: hypothesis.id, previousConfidence: 0.4, newConfidence: 0.75, evidenceRefs: [evidenceId] }),
      hypothesis.stateVersion,
    );

    expect(result.effect).toBe("RAISED");
    expect(result.hypothesis.status).toBe("SUPPORTED");
    expect(result.hypothesis.confidence).toBe(0.75);
    expect(result.hypothesis.evidenceRefs).toContain(evidenceId);
  });

  it("UB-02 CONTRADICTING_EVIDENCE: a revision lowering confidence moves ACTIVE -> CONTRADICTED", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "The new deploy caused the outage", confidence: 0.6, provenance: "R" });

    const result = await applyConfidenceRevision(
      repos.hypotheses,
      revision({ targetId: hypothesis.id, previousConfidence: 0.6, newConfidence: 0.2 }),
      hypothesis.stateVersion,
    );

    expect(result.effect).toBe("LOWERED");
    expect(result.hypothesis.status).toBe("CONTRADICTED");
  });

  it("UB-03 CONFLICTING_EVIDENCE (competing hypotheses): two Hypotheses for the same Need can independently move to SUPPORTED and CONTRADICTED", async () => {
    const favored = await repos.hypotheses.create({ needId, statement: "Cause: the deploy", confidence: 0.5, provenance: "R" });
    const rival = await repos.hypotheses.create({ needId, statement: "Cause: a network blip", confidence: 0.5, provenance: "R" });

    const favoredResult = await applyConfidenceRevision(repos.hypotheses, revision({ targetId: favored.id, newConfidence: 0.8 }), favored.stateVersion);
    const rivalResult = await applyConfidenceRevision(repos.hypotheses, revision({ targetId: rival.id, newConfidence: 0.15 }), rival.stateVersion);

    expect(favoredResult.hypothesis.status).toBe("SUPPORTED");
    expect(rivalResult.hypothesis.status).toBe("CONTRADICTED");
    const both = await repos.hypotheses.listByNeed(needId);
    expect(both).toHaveLength(2);
  });

  it("UB-04 NEW_EVIDENCE_CHANGES_PREFERRED_HYPOTHESIS: a later, stronger revision can flip a CONTRADICTED Hypothesis back to SUPPORTED", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "Cause: a network blip", confidence: 0.5, provenance: "R" });
    const first = await applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.2 }), hypothesis.stateVersion);
    expect(first.hypothesis.status).toBe("CONTRADICTED");

    const second = await applyConfidenceRevision(
      repos.hypotheses,
      revision({ targetId: hypothesis.id, previousConfidence: 0.2, newConfidence: 0.9 }),
      first.hypothesis.stateVersion,
    );

    expect(second.hypothesis.status).toBe("SUPPORTED");
    expect(second.effect).toBe("RAISED");
  });

  it("UB-05 USER_CORRECTION (modeled as a real revision with an explicit reason): applies exactly like any other revision — no special-cased bypass of the transition graph", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "Cause: the deploy", confidence: 0.7, provenance: "R" });

    const result = await applyConfidenceRevision(
      repos.hypotheses,
      revision({ targetId: hypothesis.id, previousConfidence: 0.7, newConfidence: 0.05, reason: "User confirmed the deploy was unrelated" }),
      hypothesis.stateVersion,
    );

    expect(result.hypothesis.status).toBe("CONTRADICTED");
    expect(result.hypothesis.confidence).toBe(0.05);
  });

  it("UB-06 STALE_EVIDENCE_NO_STATUS_CHANGE: a revision with newConfidence equal to current confidence is UNCHANGED and never consults the transition graph", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R", materiality: "NORMAL" });
    // Move to a terminal-adjacent state first to prove UNCHANGED skips validation entirely.
    const supported = await applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.8 }), hypothesis.stateVersion);

    const result = await applyConfidenceRevision(
      repos.hypotheses,
      revision({ targetId: hypothesis.id, previousConfidence: 0.8, newConfidence: 0.8 }),
      supported.hypothesis.stateVersion,
    );

    expect(result.effect).toBe("UNCHANGED");
    expect(result.hypothesis.status).toBe("SUPPORTED");
  });

  it("throws NotFoundError for a revision targeting a Hypothesis that does not exist", async () => {
    await expect(applyConfidenceRevision(repos.hypotheses, revision({ targetId: "00000000-0000-4000-8000-000000000000" }), 0)).rejects.toThrow(NotFoundError);
  });

  it("throws ConcurrencyConflictError for a stale expectedVersion", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    await applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.9 }), hypothesis.stateVersion);

    await expect(applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.1 }), hypothesis.stateVersion)).rejects.toThrow(
      ConcurrencyConflictError,
    );
  });

  it("a revision cannot reopen a terminal (INVALIDATED) Hypothesis — throws IllegalTransitionError", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    const invalidated = await invalidateHypothesis(repos.hypotheses, hypothesis.id, hypothesis.stateVersion);

    await expect(
      applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.9 }), invalidated.hypothesis.stateVersion),
    ).rejects.toThrow(IllegalTransitionError);
  });
});

describe("invalidateHypothesis — UncertaintyBench", () => {
  it("UB-07 HYPOTHESIS_INVALIDATION: a real invalidation is terminal and signals reopensReasoning only when materiality is HIGH/CRITICAL", async () => {
    const lowStakes = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R", materiality: "LOW" });
    const highStakes = await repos.hypotheses.create({ needId, statement: "y", confidence: 0.5, provenance: "R", materiality: "CRITICAL" });

    const lowResult = await invalidateHypothesis(repos.hypotheses, lowStakes.id, lowStakes.stateVersion);
    const highResult = await invalidateHypothesis(repos.hypotheses, highStakes.id, highStakes.stateVersion);

    expect(lowResult.hypothesis.status).toBe("INVALIDATED");
    expect(lowResult.reopensReasoning).toBe(false);
    expect(highResult.hypothesis.status).toBe("INVALIDATED");
    expect(highResult.reopensReasoning).toBe(true);
  });

  it("INVALIDATED is genuinely terminal — a second invalidation attempt (or any further transition) fails", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    const result = await invalidateHypothesis(repos.hypotheses, hypothesis.id, hypothesis.stateVersion);

    await expect(invalidateHypothesis(repos.hypotheses, hypothesis.id, result.hypothesis.stateVersion)).rejects.toThrow(IllegalTransitionError);
  });
});

describe("supersedeHypothesis — UncertaintyBench", () => {
  it("UB-08 SUPERSEDE: creates a real, linked replacement and terminally supersedes the original", async () => {
    const original = await repos.hypotheses.create({ needId, statement: "Cause: the deploy", confidence: 0.6, provenance: "R" });

    const result = await supersedeHypothesis(repos.hypotheses, original.id, original.stateVersion, {
      needId,
      statement: "Cause: the deploy's config change specifically, not the deploy itself",
      confidence: 0.7,
      provenance: "R, refining the original theory given new Evidence",
    });

    expect(result.superseded.status).toBe("SUPERSEDED");
    expect(result.replacement.supersedesId).toBe(original.id);
    expect(result.replacement.status).toBe("ACTIVE");
  });
});

describe("reopenHypothesis — UncertaintyBench", () => {
  it("UB-09 REOPEN_REASONING: a CONTRADICTED Hypothesis can be explicitly reopened to ACTIVE for renewed consideration", async () => {
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    const contradicted = await applyConfidenceRevision(repos.hypotheses, revision({ targetId: hypothesis.id, newConfidence: 0.1 }), hypothesis.stateVersion);
    expect(contradicted.hypothesis.status).toBe("CONTRADICTED");

    const reopened = await reopenHypothesis(repos.hypotheses, hypothesis.id, contradicted.hypothesis.stateVersion);

    expect(reopened.status).toBe("ACTIVE");
  });

  it("a terminal (SUPERSEDED) Hypothesis cannot be reopened", async () => {
    const original = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    const { superseded } = await supersedeHypothesis(repos.hypotheses, original.id, original.stateVersion, {
      needId,
      statement: "y",
      confidence: 0.5,
      provenance: "R",
    });

    await expect(reopenHypothesis(repos.hypotheses, original.id, superseded.stateVersion)).rejects.toThrow(IllegalTransitionError);
  });
});

describe("UB-10 DOWNSTREAM_WORK_STALENESS — honest structural limit, not simulated", () => {
  it("no real link exists between a Hypothesis and any TaskCapsule/WorkNode in this schema, so 'downstream Work becomes stale after invalidation' cannot be mechanically tested — recorded as a structural fact, not fabricated behavior", async () => {
    // A real Hypothesis and a real TaskCapsule can both exist under the
    // same Need, but nothing in `task_capsules` (contextRefs/evidenceRefs/
    // skillRefs) or `hypotheses` references the other. This test exists
    // to make that absence explicit and machine-checked (it will fail
    // loudly if a future schema change adds such a link without updating
    // this test), rather than silently assumed.
    const hypothesis = await repos.hypotheses.create({ needId, statement: "x", confidence: 0.5, provenance: "R" });
    expect(Object.keys(hypothesis)).not.toContain("taskCapsuleRefs");
    expect(Object.keys(hypothesis)).not.toContain("workNodeRefs");
  });
});
