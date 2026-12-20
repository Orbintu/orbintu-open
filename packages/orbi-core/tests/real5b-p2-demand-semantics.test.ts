import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CreateDecisionQueueEntryInput, DecisionQueueEntryRow, NeedRow, RequirementRow } from "@orbintu/db";
import { REQUESTED_OUTPUT_DESCRIPTION, assessAtomCoverage, assessGaps, runSchedulerLoop, selectSchedulerAction, type CoverageTopology, type DemandInput, type GapAssessmentInput, type OControlPorts, type SchedulerDeps } from "../src/index.js";

/**
 * REAL-5B-S P2 — the smoke Need "I want today news on AI." exposed two real defects, traced past the UI to their actual source:
 *
 * 1. R (the model) classified "provide a summary of today's AI news" as demandType KNOWLEDGE, not INFORMATION. `b/coverage.ts` was already CORRECT — a
 *    human is a legitimate supplier for KNOWLEDGE/JUDGMENT/AUTHORITY, and INFORMATION was never in that list (P2-06/07/08 lock this in) — so the bug was
 *    upstream, in R's classification, not in coverage falling back to a human because a capability was missing. Fixed with explicit demandType guidance
 *    in the R prompt (`REQUESTED_OUTPUT_DESCRIPTION`): KNOWLEDGE is a private fact only the person has; INFORMATION is an external, potentially fetchable
 *    fact that stays INFORMATION even with nothing currently able to fetch it. P2-01..05 pin the CONTRACT this guidance describes (not a live model call).
 *
 * 2. The scheduler's ASK_USER case created a brand-new DecisionQueueEntry every time O reached ASK_USER for a Requirement, with no check for an existing
 *    open one — and a re-run of R after a correction (or even non-deterministic re-wording of the SAME demand) is exactly the kind of thing that keeps
 *    reaching ASK_USER again. Fixed: at most one OPEN (PENDING/BATCHED) entry per (Need, Requirement) at a time (P2-10..13), and its summary names the
 *    Requirement's own text instead of a fixed generic phrase (P2-09) when the reason is `humanInputGap`.
 */

function fakeNeed(overrides: Partial<NeedRow> = {}): NeedRow {
  return { id: randomUUID(), workspaceId: randomUUID(), projectId: null, goalId: null, originatingEventId: null, title: "Test Need", description: null, currentReality: null, desiredReality: null, status: "EXECUTING", stateVersion: 0, createdAt: new Date(), updatedAt: new Date(), ...overrides } as NeedRow;
}
function fakeRequirement(needId: string, overrides: Partial<RequirementRow> = {}): RequirementRow {
  return { id: randomUUID(), needId, description: "Provide a summary of today's AI news.", status: "UNSATISFIED", criticality: "NORMAL", stateVersion: 0, createdAt: new Date(), updatedAt: new Date(), ...overrides } as RequirementRow;
}
const unusedPort = { run: async () => ({ summary: "unused" }) };
const ports: OControlPorts = { r: unusedPort, b: unusedPort, i: unusedPort };
const humanNeededSignal = { semanticCurrent: true, demand: { known: true, unresolvedCount: 1 }, coverageCurrent: true, coverage: { status: "COVERED" as const, humanInputRequired: true, humanInputAlreadyRequested: false, criticalUnsuppliable: false }, truth: { needsObservation: false, observationAttemptedAtCurrentState: false } };

describe("P2-01..05 the R prompt's demandType contract distinguishes KNOWLEDGE from INFORMATION (and the rest)", () => {
  const prompt = REQUESTED_OUTPUT_DESCRIPTION.join(" ");
  it("P2-01 explains INFORMATION as external/fetchable and never becoming the person's job merely because nothing can fetch it yet", () => {
    expect(prompt).toMatch(/INFORMATION = an EXTERNAL, potentially fetchable fact/);
    expect(prompt).toMatch(/never becomes the person's job just because nothing can fetch it yet/);
  });
  it("P2-02/03 explains JUDGMENT and AUTHORITY as the person's own call/permission", () => {
    expect(prompt).toMatch(/JUDGMENT = a preference or a call only the person should make/);
    expect(prompt).toMatch(/AUTHORITY = a permission only the person can grant/);
  });
  it("P2-04 explains KNOWLEDGE as strictly private to the person, not merely unavailable to the machine", () => {
    expect(prompt).toMatch(/KNOWLEDGE = a private fact only the person themselves has or decides/);
  });
  it("P2-05 explains VERIFICATION as confirming something is true", () => {
    expect(prompt).toMatch(/VERIFICATION = confirming something is actually true/);
  });
});

describe("P2-06/07/08 coverage.ts: missing capability never mutates demand type, and never manufactures AUTHORITY", () => {
  const topology: CoverageTopology = { workspaceId: "ws-1", capabilities: [], resources: [], skills: [] };
  const demand = (type: DemandInput["type"], description = "x"): DemandInput => ({ requirementId: "req-1", type, description });

  it("P2-06 an uncovered INFORMATION demand stays type INFORMATION (never becomes KNOWLEDGE/AUTHORITY) and is not human-suppliable", () => {
    const { coverage } = assessAtomCoverage(demand("INFORMATION", "today's AI news"), topology);
    expect(coverage.demandType).toBe("INFORMATION");
    expect(coverage.status).not.toBe("COVERED");
    expect(coverage.suppliers.some((s) => s.supplierClass === "USER")).toBe(false);
  });

  it("P2-07 an uncovered EXECUTION demand stays type EXECUTION and is not human-suppliable", () => {
    const { coverage } = assessAtomCoverage(demand("EXECUTION", "run the deploy script"), topology);
    expect(coverage.demandType).toBe("EXECUTION");
    expect(coverage.suppliers.some((s) => s.supplierClass === "USER")).toBe(false);
  });

  it("P2-08 a missing capability cannot manufacture an AUTHORITY supplier for a non-AUTHORITY demand", () => {
    for (const type of ["INFORMATION", "EXECUTION", "VERIFICATION"] as const) {
      const { coverage } = assessAtomCoverage(demand(type), topology);
      expect(coverage.suppliers.every((s) => s.capabilityKind !== "USER_AUTHORITY")).toBe(true);
    }
  });

  it("KNOWLEDGE/JUDGMENT/AUTHORITY are, correctly, always human-suppliable — the fix is upstream (R's classification), not here", () => {
    for (const type of ["KNOWLEDGE", "JUDGMENT", "AUTHORITY"] as const) {
      const { coverage } = assessAtomCoverage(demand(type), topology);
      expect(coverage.suppliers.some((s) => s.supplierClass === "USER")).toBe(true);
    }
  });
});

describe("P2-09 an uncovered/human-needed Demand's attention card names the actual Requirement, not a generic authority phrase", () => {
  it("humanInputGap's summary is the Requirement's own text", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { description: "Provide a summary of today's AI news, including key developments and notable articles." });
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return []; }, async create(input) { created.push(input); return { id: randomUUID(), stateVersion: 0, createdAt: new Date(), surfacedAt: null, resolvedAt: null, ...input } as never; } },
    };
    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(result.terminationReason).toBe("ASK_USER");
    expect(created).toHaveLength(1);
    expect(created[0]!.summary).toBe("ORBINTU needs this from you: Provide a summary of today's AI news, including key developments and notable articles.");
    expect(created[0]!.summary).not.toMatch(/private knowledge/);
  });

  it("falls back to the old generic phrase only when no Requirement text is available", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { description: "" });
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return []; }, async create(input) { created.push(input); return { id: randomUUID(), stateVersion: 0, createdAt: new Date(), surfacedAt: null, resolvedAt: null, ...input } as never; } },
    };
    await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created[0]!.summary).toBe("Demand for authority, judgment or private knowledge can only be supplied by the user");
  });
});

describe("P2-10..13 at most one open attention item per Requirement; resolved/different ones are unaffected", () => {
  const openEntry = (needId: string, requirementId: string, summary: string, status: DecisionQueueEntryRow["status"] = "PENDING"): DecisionQueueEntryRow =>
    ({ id: randomUUID(), needId, requirementId, summary, urgency: "NORMAL", requiresDecision: true, canBeBatched: true, status, stateVersion: 0, createdAt: new Date(), surfacedAt: null, resolvedAt: null } as DecisionQueueEntryRow);

  it("P2-10 repeated ASK_USER for the SAME Requirement, with an existing PENDING entry, creates zero new entries (idempotent)", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    const existing = [openEntry(need.id, requirement.id, "ORBINTU needs this from you: Provide a summary of today's AI news.")];
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return existing; }, async create(input) { created.push(input); return existing[0]!; } },
    };
    for (let i = 0; i < 3; i++) await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created).toHaveLength(0);
  });

  it("also idempotent for a BATCHED (deferred, still open) existing entry", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    const existing = [openEntry(need.id, requirement.id, "x", "BATCHED")];
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return existing; }, async create(input) { created.push(input); return existing[0]!; } },
    };
    await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created).toHaveLength(0);
  });

  it("P2-12 a RESOLVED entry does not block a fresh one — once answered, O may ask again if still needed", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    const existing = [openEntry(need.id, requirement.id, "old", "RESOLVED")];
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return existing; }, async create(input) { created.push(input); return existing[0]!; } },
    };
    await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created).toHaveLength(1);
  });

  it("P2-11/13 an open item on a DIFFERENT Requirement of the same Need never suppresses this one — two genuinely distinct asks each get their own entry", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    const otherRequirementId = randomUUID();
    const existing = [openEntry(need.id, otherRequirementId, "a different, unrelated ask")];
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      canonicalSignals: async () => humanNeededSignal,
      decisionQueue: { async listByNeed() { return existing; }, async create(input) { created.push(input); return existing[0]!; } },
    };
    await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created).toHaveLength(1); expect(created[0]!.requirementId).toBe(requirement.id);
  });

  it("without listByNeed on the dep (older/minimal callers), behavior is unchanged: it always creates (no regression for a caller that never opted in)", async () => {
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { status: "UNKNOWN" });
    const created: CreateDecisionQueueEntryInput[] = [];
    const deps: SchedulerDeps = {
      needs: { async getById() { return need; }, async updateWithVersion() { throw new Error("must not write"); } },
      requirements: { async getById() { return requirement; }, async listByNeed() { return [requirement]; }, async updateWithVersion() { throw new Error("must not write"); } },
      evidence: { async listBySubject() { return []; } },
      work: { async listWorkNodesByRequirement() { return []; } },
      decisionQueue: { async create(input) { created.push(input); return { id: randomUUID(), stateVersion: 0, createdAt: new Date(), surfacedAt: null, resolvedAt: null, ...input } as never; } },
    };
    await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });
    expect(created).toHaveLength(1);
  });
});

describe("assessGaps sanity: humanInputGap only ever fires from real coverage signals, categorization unaffected by this milestone", () => {
  it("humanInputGap true selects ASK_USER; humanInputAlreadyRequested true selects WAIT instead (no duplicate ask at the gap level either)", () => {
    const base: Partial<GapAssessmentInput> = { needStatus: "EXECUTING", requirementStatus: "UNSATISFIED", requirementCriticality: "NORMAL", allRequirementStatuses: ["UNSATISFIED"], knownEvidenceCount: 0, workAlreadyFormed: false, history: { attemptedRunR: true, attemptedRunB: true, attemptedRunI: true } };
    const ask = assessGaps({ ...base, canonical: humanNeededSignal } as GapAssessmentInput);
    expect(selectSchedulerAction(ask)).toBe("ASK_USER");
    const wait = assessGaps({ ...base, canonical: { ...humanNeededSignal, coverage: { ...humanNeededSignal.coverage, humanInputAlreadyRequested: true } } } as GapAssessmentInput);
    expect(selectSchedulerAction(wait)).toBe("WAIT");
  });
});
