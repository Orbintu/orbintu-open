import { describe, expect, it } from "vitest";
import {
  MINIMUM_OBSERVATION_WINDOW_DAYS,
  runPersonalShadowMode,
  summarizePersonalShadowSession,
  type PersonalShadowReview,
  type PersonalShadowRun,
  type PersonalShadowSessionEntry,
  type ScopeCandidate,
} from "../src/index.js";
import type { SignalResolutionProposal } from "../src/index.js";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";

function proposal(overrides: Partial<SignalResolutionProposal> = {}): SignalResolutionProposal {
  return { kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "a real defect", confidence: 0.8, alternativeCategories: [], ...overrides };
}

describe("runPersonalShadowMode — POR-17 real pipeline, no consequential write", () => {
  it("runs the real resolveScope -> reconcilePersonalState pipeline and returns a real, non-persisted proposal", () => {
    const run = runPersonalShadowMode({
      workspaceId: WORKSPACE,
      signalText: "Login page throws an error",
      scopeCandidates: [],
      signalProposal: proposal(),
    });

    expect(run.reconciliation.type).toBe("CREATE");
    expect(run.scopeOutcome.kind).toBe("NEW_SCOPE");
    expect(run.workspaceId).toBe(WORKSPACE);
    expect(run.runId).toMatch(/^shadow-/);
  });

  it("REUSEs against a real existing candidate, exactly like the real (non-shadow) pipeline would", () => {
    const candidates: ScopeCandidate[] = [{ kind: "NEED", id: "22222222-2222-4222-8222-222222222222", title: "Login page throws an error on reset" }];
    const run = runPersonalShadowMode({
      workspaceId: WORKSPACE,
      signalText: "Login page still throws an error on reset",
      scopeCandidates: candidates,
      signalProposal: proposal(),
    });

    expect(run.reconciliation.type).toBe("REUSE");
  });

  it("a NO_ACTION signalProposal (the honest no-provider fallback) reconciles to NO_ACTION, never fabricating a category", () => {
    const run = runPersonalShadowMode({
      workspaceId: WORKSPACE,
      signalText: "Something happened",
      scopeCandidates: [],
      signalProposal: proposal({ category: "NO_ACTION", confidence: 0 }),
    });

    expect(run.reconciliation.type).toBe("NO_ACTION");
  });
});

describe("summarizePersonalShadowSession — POR-17 real, aggregated reviewer feedback", () => {
  function entry(action: PersonalShadowReview["action"], capturedAt: string): PersonalShadowSessionEntry {
    const run: PersonalShadowRun = {
      runId: `shadow-${capturedAt}`,
      workspaceId: WORKSPACE,
      signalText: "x",
      capturedAt,
      signalProposal: proposal(),
      scopeOutcome: { kind: "NEW_SCOPE" },
      reconciliation: { type: "CREATE", entityKind: "NEED", title: "x", rationale: "x", sourceSignalProposal: proposal() },
    };
    const review: PersonalShadowReview = { runId: run.runId, reviewerId: "alex", reviewedAt: capturedAt, action };
    return { run, review };
  }

  it("counts every real action and computes signalResolutionAccuracy from real ACCEPT counts", () => {
    const summary = summarizePersonalShadowSession([
      entry("ACCEPT", "2026-01-01T00:00:00.000Z"),
      entry("ACCEPT", "2026-01-02T00:00:00.000Z"),
      entry("CORRECT", "2026-01-03T00:00:00.000Z"),
      entry("REJECT", "2026-01-04T00:00:00.000Z"),
    ]);

    expect(summary.totalRuns).toBe(4);
    expect(summary.actionCounts.ACCEPT).toBe(2);
    expect(summary.actionCounts.CORRECT).toBe(1);
    expect(summary.actionCounts.REJECT).toBe(1);
    expect(summary.signalResolutionAccuracy).toBe(0.5);
  });

  it("reports 0 runs and 0 accuracy, never NaN, for an empty session", () => {
    const summary = summarizePersonalShadowSession([]);
    expect(summary.totalRuns).toBe(0);
    expect(summary.signalResolutionAccuracy).toBe(0);
    expect(summary.periodStart).toBeNull();
    expect(summary.periodEnd).toBeNull();
    expect(summary.periodDays).toBe(0);
    expect(summary.meetsMinimumObservationWindow).toBe(false);
  });

  it("does not meet the minimum observation window for a burst of runs captured on the same day, no matter how many", () => {
    const summary = summarizePersonalShadowSession([
      entry("ACCEPT", "2026-01-01T00:00:00.000Z"),
      entry("ACCEPT", "2026-01-01T01:00:00.000Z"),
      entry("ACCEPT", "2026-01-01T02:00:00.000Z"),
    ]);
    expect(summary.meetsMinimumObservationWindow).toBe(false);
  });

  it("meets the minimum observation window once real entries span at least the phase's own ≥1-2 week bar", () => {
    const summary = summarizePersonalShadowSession([
      entry("ACCEPT", "2026-01-01T00:00:00.000Z"),
      entry("ACCEPT", `2026-01-0${MINIMUM_OBSERVATION_WINDOW_DAYS + 1}T00:00:00.000Z`),
    ]);
    expect(summary.periodDays).toBeGreaterThanOrEqual(MINIMUM_OBSERVATION_WINDOW_DAYS);
    expect(summary.meetsMinimumObservationWindow).toBe(true);
  });
});
