import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConcurrencyConflictError, NotFoundError, type EvidenceRow, type NeedRow, type RequirementRow, type WorkNodeRow } from "@orbintu/db";
import type { NeedStatus, RequirementStatus } from "@orbintu/domain";
import { computeIterationSignature, isNoProgress, runSchedulerLoop, type OControlPorts, type SchedulerDeps } from "../src/index.js";

/**
 * A minimal, deterministic in-memory fake of just the repository surface
 * `runSchedulerLoop` depends on — real optimistic-concurrency semantics
 * (stateVersion bump on write, ConcurrencyConflictError on a stale
 * expectedVersion), no Postgres. Used here to test the loop's own
 * orchestration logic (budget/no-progress/stale-state handling) fast and
 * in isolation; `packages/loop`'s integration test proves the same loop
 * against real persistence and real B/I ports.
 */
function createFakeDeps(overrides?: { onRequirementUpdate?: (id: string) => void }): {
  deps: SchedulerDeps;
  needs: Map<string, NeedRow>;
  requirements: Map<string, RequirementRow>;
  evidenceBySubject: Map<string, EvidenceRow[]>;
  workNodesByRequirement: Map<string, WorkNodeRow[]>;
} {
  const needs = new Map<string, NeedRow>();
  const requirements = new Map<string, RequirementRow>();
  const evidenceBySubject = new Map<string, EvidenceRow[]>();
  const workNodesByRequirement = new Map<string, WorkNodeRow[]>();

  const deps: SchedulerDeps = {
    needs: {
      async getById(id) {
        return needs.get(id) ?? null;
      },
      async updateWithVersion(id, expectedVersion, patch) {
        const current = needs.get(id);
        if (!current) throw new NotFoundError("Need", id);
        if (current.stateVersion !== expectedVersion) {
          throw new ConcurrencyConflictError("Need", id, expectedVersion, current.stateVersion);
        }
        const updated = { ...current, ...patch, stateVersion: current.stateVersion + 1 } as NeedRow;
        needs.set(id, updated);
        return updated;
      },
    },
    requirements: {
      async getById(id) {
        return requirements.get(id) ?? null;
      },
      async listByNeed(needId) {
        return [...requirements.values()].filter((row) => row.needId === needId);
      },
      async updateWithVersion(id, expectedVersion, patch) {
        overrides?.onRequirementUpdate?.(id);
        const current = requirements.get(id);
        if (!current) throw new NotFoundError("Requirement", id);
        if (current.stateVersion !== expectedVersion) {
          throw new ConcurrencyConflictError("Requirement", id, expectedVersion, current.stateVersion);
        }
        const updated = { ...current, ...patch, stateVersion: current.stateVersion + 1 } as RequirementRow;
        requirements.set(id, updated);
        return updated;
      },
    },
    evidence: {
      async listBySubject(_subjectType, subjectId) {
        return evidenceBySubject.get(subjectId) ?? [];
      },
      async getById(id) {
        for (const rows of evidenceBySubject.values()) {
          const found = rows.find((row) => row.id === id);
          if (found) return found;
        }
        return null;
      },
    },
    work: {
      async listWorkNodesByRequirement(requirementId) {
        return workNodesByRequirement.get(requirementId) ?? [];
      },
    },
  };

  return { deps, needs, requirements, evidenceBySubject, workNodesByRequirement };
}

function fakeNeed(overrides: Partial<NeedRow> = {}): NeedRow {
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    projectId: null,
    goalId: null,
    originatingEventId: null,
    title: "Test Need",
    description: null,
    currentReality: null,
    desiredReality: null,
    status: "UNDERSTANDING" as NeedStatus,
    stateVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as NeedRow;
}

function fakeRequirement(needId: string, overrides: Partial<RequirementRow> = {}): RequirementRow {
  return {
    id: randomUUID(),
    needId,
    description: "Test Requirement",
    status: "UNSATISFIED" as RequirementStatus,
    criticality: "NORMAL",
    stateVersion: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as RequirementRow;
}

function fakeEvidence(overrides: Partial<EvidenceRow> = {}): EvidenceRow {
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    type: "DIRECTLY_OBSERVED",
    proposition: "Test proposition",
    content: "Test content",
    value: null,
    confidence: null,
    provenanceSource: "USER",
    provenanceSourceRef: null,
    provenanceCapturedAt: new Date(),
    provenanceActorId: null,
    verificationMethod: null,
    verificationVerifiedAt: null,
    verificationVerifierId: null,
    observedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as EvidenceRow;
}

const unusedRPort = { run: async () => ({ summary: "unused" }) };
const unusedBPort = { run: async () => ({ summary: "unused" }) };
const unusedIPort = { run: async () => ({ summary: "unused" }) };
const ports: OControlPorts = { r: unusedRPort, b: unusedBPort, i: unusedIPort };

describe("runSchedulerLoop — cognition budget exhaustion", () => {
  it("gives up rather than loop forever when maxIterations is exceeded before reaching a terminal state", async () => {
    const { deps, needs, requirements } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    // The happy path from a fresh Requirement (RUN_R -> RUN_B -> RUN_I ->
    // FORM_WORK) takes 4 steps; capping the budget at 2 must stop the
    // loop partway through rather than silently finishing anyway.
    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id }, { maxIterations: 2 });

    expect(result.terminationReason).toBe("COGNITION_BUDGET_EXHAUSTED");
    expect(result.steps).toHaveLength(2);
    expect(result.finalRequirementStatus).toBe("UNSATISFIED");
  });
});

describe("runSchedulerLoop — INT-14 adaptive cognition budget", () => {
  it("an explicit maxIterations always wins outright, even for a CRITICAL Requirement", async () => {
    const { deps, needs, requirements } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { criticality: "CRITICAL" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id }, { maxIterations: 2 });

    expect(result.terminationReason).toBe("COGNITION_BUDGET_EXHAUSTED");
    expect(result.steps).toHaveLength(2);
  });

  // A real I port that adds one distinct new Evidence row every single
  // call, so knownEvidenceCountAtLastRunR (INT-13) never matches the
  // current count — perpetual semantic revalidation, which never
  // reaches a terminal state on its own. Used only to make the real
  // adapted ceiling observable via how many steps the loop actually
  // takes before COGNITION_BUDGET_EXHAUSTED.
  function growingEvidencePort(evidenceBySubject: Map<string, EvidenceRow[]>, requirementId: string) {
    return {
      async run() {
        const existing = evidenceBySubject.get(requirementId) ?? [];
        evidenceBySubject.set(requirementId, [...existing, fakeEvidence()]);
        return { summary: "gathered more" };
      },
    };
  }

  it("a NORMAL-criticality Requirement with no explicit maxIterations gets exactly the pre-INT-14 flat default (12)", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { criticality: "NORMAL" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    const perpetualPorts: OControlPorts = { r: unusedRPort, b: unusedBPort, i: growingEvidencePort(evidenceBySubject, requirement.id) };

    const result = await runSchedulerLoop(deps, perpetualPorts, { needId: need.id, requirementId: requirement.id });

    expect(result.terminationReason).toBe("COGNITION_BUDGET_EXHAUSTED");
    expect(result.steps).toHaveLength(12);
  });

  it("a CRITICAL-criticality Requirement with no explicit maxIterations gets a real, larger adapted budget than 12", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { criticality: "CRITICAL" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    const perpetualPorts: OControlPorts = { r: unusedRPort, b: unusedBPort, i: growingEvidencePort(evidenceBySubject, requirement.id) };

    const result = await runSchedulerLoop(deps, perpetualPorts, { needId: need.id, requirementId: requirement.id });

    expect(result.terminationReason).toBe("COGNITION_BUDGET_EXHAUSTED");
    expect(result.steps.length).toBeGreaterThan(12);
  });
});

describe("runSchedulerLoop — terminal short-circuit for NO_ACTION", () => {
  it("stops immediately, without looping, once nothing is left to do", async () => {
    const { deps, needs, requirements } = createFakeDeps();
    const need = fakeNeed({ status: "COMPLETED" });
    const requirement = fakeRequirement(need.id, { status: "NOT_APPLICABLE" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id }, { maxIterations: 10 });

    expect(result.terminationReason).toBe("NO_ACTION");
    expect(result.steps).toHaveLength(1);
  });
});

describe("no-progress loop prevention (progress.ts)", () => {
  // By construction, every non-terminal SchedulerAction this milestone
  // selects always changes the signature the moment it runs (see
  // progress.ts's own doc comment) — so `runSchedulerLoop` itself never
  // exercises this path today. It is tested directly here as the
  // structural safety net it actually is, against a fabricated repeat
  // rather than one the current happy-path logic can produce.
  it("flags an identical consecutive signature as no-progress", () => {
    const input = {
      action: "RUN_I" as const,
      needStatus: "EXECUTING" as const,
      needStateVersion: 0,
      requirementStatus: "UNSATISFIED" as const,
      requirementStateVersion: 0,
      history: { attemptedRunR: true, attemptedRunB: true, attemptedRunI: false },
    };
    const signature = computeIterationSignature(input);

    expect(isNoProgress(signature, signature)).toBe(true);
  });

  it("does not flag the very first iteration, which has no previous signature", () => {
    const signature = computeIterationSignature({
      action: "RUN_R",
      needStatus: "UNDERSTANDING",
      needStateVersion: 0,
      requirementStatus: "UNSATISFIED",
      requirementStateVersion: 0,
      history: { attemptedRunR: false, attemptedRunB: false, attemptedRunI: false },
    });

    expect(isNoProgress(signature, undefined)).toBe(false);
  });

  it("does not flag two genuinely different signatures", () => {
    const first = computeIterationSignature({
      action: "RUN_R",
      needStatus: "UNDERSTANDING",
      needStateVersion: 0,
      requirementStatus: "UNSATISFIED",
      requirementStateVersion: 0,
      history: { attemptedRunR: false, attemptedRunB: false, attemptedRunI: false },
    });
    const second = computeIterationSignature({
      action: "RUN_B",
      needStatus: "UNDERSTANDING",
      needStateVersion: 0,
      requirementStatus: "UNSATISFIED",
      requirementStateVersion: 0,
      history: { attemptedRunR: true, attemptedRunB: false, attemptedRunI: false },
    });

    expect(isNoProgress(second, first)).toBe(false);
  });
});

describe("runSchedulerLoop — stale state / concurrent version change", () => {
  it("terminates gracefully with STALE_STATE instead of crashing when a concurrent writer changes the Requirement mid-loop", async () => {
    let updateCount = 0;
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps({
      onRequirementUpdate: (id) => {
        updateCount += 1;
        if (updateCount === 1) {
          // Simulate a concurrent external writer bumping the row's
          // version between this loop's read and its first write.
          const row = requirements.get(id)!;
          requirements.set(id, { ...row, stateVersion: row.stateVersion + 5 });
        }
      },
    });
    const need = fakeNeed({ status: "EXECUTING" });
    const requirement = fakeRequirement(need.id, { status: "SATISFIED_UNVERIFIED" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    evidenceBySubject.set(requirement.id, [fakeEvidence()]);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id }, { maxIterations: 10 });

    expect(result.terminationReason).toBe("STALE_STATE");
    expect(result.finalRequirementStatus).toBe("SATISFIED_UNVERIFIED");
  });
});

describe("runSchedulerLoop — recursive RBI iteration to FORM_WORK", () => {
  it("automatically drives RUN_R -> RUN_B -> RUN_I -> FORM_WORK for a fresh Requirement with no Evidence, with zero manual stepping", async () => {
    const { deps, needs, requirements } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });

    expect(result.steps.map((step) => step.action)).toEqual(["RUN_R", "RUN_B", "RUN_I", "FORM_WORK"]);
    expect(result.terminationReason).toBe("FORM_WORK");
  });
});

describe("runSchedulerLoop — verified requirement and completion path", () => {
  it("automatically drives all the way to COMPLETE_NEED when real Evidence already exists", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    evidenceBySubject.set(requirement.id, [fakeEvidence()]);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });

    expect(result.steps.map((step) => step.action)).toEqual([
      "RUN_R",
      "RUN_B",
      "RUN_I",
      "VERIFY_REQUIREMENT",
      "VERIFY_NEED",
      "COMPLETE_NEED",
    ]);
    expect(result.terminationReason).toBe("COMPLETED");
    expect(result.finalNeedStatus).toBe("COMPLETED");
    expect(result.finalRequirementStatus).toBe("VERIFIED");
  });

  it("asks the user instead of silently verifying a CRITICAL Requirement", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { criticality: "CRITICAL" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    evidenceBySubject.set(requirement.id, [fakeEvidence()]);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });

    expect(result.steps.map((step) => step.action)).toEqual(["RUN_R", "RUN_B", "RUN_I", "ASK_USER"]);
    expect(result.terminationReason).toBe("ASK_USER");
    expect(result.finalRequirementStatus).toBe("UNSATISFIED");
  });
});

describe("runSchedulerLoop — external dependency", () => {
  it("terminates immediately with WAIT for a BLOCKED Requirement, never touching R/B/I", async () => {
    const { deps, needs, requirements } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id, { status: "BLOCKED" });
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });

    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]!.action).toBe("WAIT");
    expect(result.terminationReason).toBe("WAIT");
  });
});

describe("runSchedulerLoop — INT-13 RECURSIVE_CONTROL_PROVEN: real Evidence materially changing mid-run forces a genuine second R->B->I pass", () => {
  it("drives RUN_R -> RUN_B -> RUN_I -> RUN_R (again) -> RUN_B (again) -> RUN_I (again) -> VERIFY_REQUIREMENT, never verifying on stale Evidence R never saw", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);

    // Deterministic, orchestration-only fake: this proves recursive
    // CONTROL flow, never reasoning quality — REAL_REASONING_QUALITY_PROVEN
    // is a different claim this test makes no attempt at. On its first
    // real call, the fake I port persists one real Evidence row for this
    // Requirement itself — simulating a completed real information-
    // gathering action (INT-11's retrieval loop feeding a real
    // EvidenceRepository), never fabricating a result the scheduler
    // itself then has to trust blindly.
    let iCallCount = 0;
    const recursiveIPort = {
      async run() {
        iCallCount += 1;
        if (iCallCount === 1) {
          evidenceBySubject.set(requirement.id, [fakeEvidence({ proposition: "Newly gathered real Evidence" })]);
        }
        return { summary: `i-call-${iCallCount}` };
      },
    };
    const recursivePorts: OControlPorts = { r: unusedRPort, b: unusedBPort, i: recursiveIPort };

    const result = await runSchedulerLoop(deps, recursivePorts, { needId: need.id, requirementId: requirement.id });

    expect(result.steps.map((step) => step.action)).toEqual([
      "RUN_R",
      "RUN_B",
      "RUN_I",
      "RUN_R",
      "RUN_B",
      "RUN_I",
      "VERIFY_REQUIREMENT",
      "VERIFY_NEED",
      "COMPLETE_NEED",
    ]);
    expect(result.terminationReason).toBe("COMPLETED");
    // The real, observable proof this was genuine recursion, not two
    // independent runs: exactly one extra RUN_R beyond the first pass.
    expect(result.steps.filter((step) => step.action === "RUN_R")).toHaveLength(2);
    expect(iCallCount).toBe(2);
  });

  it("never triggers a second RUN_R when Evidence never actually changes between I's runs", async () => {
    const { deps, needs, requirements, evidenceBySubject } = createFakeDeps();
    const need = fakeNeed();
    const requirement = fakeRequirement(need.id);
    needs.set(need.id, need);
    requirements.set(requirement.id, requirement);
    evidenceBySubject.set(requirement.id, [fakeEvidence()]);

    const result = await runSchedulerLoop(deps, ports, { needId: need.id, requirementId: requirement.id });

    expect(result.steps.filter((step) => step.action === "RUN_R")).toHaveLength(1);
    expect(result.terminationReason).toBe("COMPLETED");
  });
});
