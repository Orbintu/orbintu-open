import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assessCommitmentUrgency, assessOpenLoopFreshness, reconcileTemporalState } from "../src/index.js";
import type { CommitmentRow, OpenLoopRow } from "../src/index.js";

function commitment(overrides: Partial<CommitmentRow> = {}): CommitmentRow {
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    description: "Submit the enrollment renewal form",
    owner: "Alex",
    counterparty: null,
    responsibilityId: null,
    dueAt: null,
    status: "OPEN",
    completionEvidenceId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as CommitmentRow;
}

function openLoop(overrides: Partial<OpenLoopRow> = {}): OpenLoopRow {
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    what: "The apartment application",
    why: null,
    needId: null,
    goalId: null,
    projectId: null,
    waitingOn: "A reply from the landlord",
    expectedEvent: null,
    expectedResolution: null,
    waitConditionId: null,
    escalationCondition: null,
    status: "OPEN",
    freshness: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as OpenLoopRow;
}

const NOW = new Date("2026-06-01T00:00:00.000Z");

describe("assessCommitmentUrgency", () => {
  it("returns NO_DEADLINE for a Commitment with no real dueAt", () => {
    expect(assessCommitmentUrgency(commitment(), { now: NOW }).urgency).toBe("NO_DEADLINE");
  });

  it("returns OVERDUE when dueAt has already passed", () => {
    const result = assessCommitmentUrgency(commitment({ dueAt: new Date("2026-05-01T00:00:00.000Z") }), { now: NOW });
    expect(result.urgency).toBe("OVERDUE");
  });

  it("returns DUE_SOON when dueAt falls within the real due-soon window", () => {
    const dueAt = new Date(NOW.getTime() + 12 * 60 * 60 * 1000);
    expect(assessCommitmentUrgency(commitment({ dueAt }), { now: NOW }).urgency).toBe("DUE_SOON");
  });

  it("returns ON_TRACK when dueAt is comfortably in the future", () => {
    const dueAt = new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000);
    expect(assessCommitmentUrgency(commitment({ dueAt }), { now: NOW }).urgency).toBe("ON_TRACK");
  });

  it("respects a real, caller-supplied dueSoonWindowMs", () => {
    const dueAt = new Date(NOW.getTime() + 12 * 60 * 60 * 1000);
    const result = assessCommitmentUrgency(commitment({ dueAt }), { now: NOW, dueSoonWindowMs: 60 * 1000 });
    expect(result.urgency).toBe("ON_TRACK");
  });
});

describe("assessOpenLoopFreshness", () => {
  it("returns FRESH for a recently-confirmed OpenLoop", () => {
    const freshness = new Date(NOW.getTime() - 60 * 1000);
    expect(assessOpenLoopFreshness(openLoop({ freshness }), { now: NOW }).status).toBe("FRESH");
  });

  it("returns STALE for an OpenLoop whose freshness has aged past the real threshold", () => {
    const freshness = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);
    expect(assessOpenLoopFreshness(openLoop({ freshness }), { now: NOW }).status).toBe("STALE");
  });

  it("respects a real, caller-supplied maxFreshnessAgeMs", () => {
    const freshness = new Date(NOW.getTime() - 60 * 1000);
    const result = assessOpenLoopFreshness(openLoop({ freshness }), { now: NOW, maxFreshnessAgeMs: 1000 });
    expect(result.status).toBe("STALE");
  });
});

describe("reconcileTemporalState", () => {
  it("aggregates real overdue/due-soon Commitments and stale OpenLoops", () => {
    const overdue = commitment({ dueAt: new Date("2026-05-01T00:00:00.000Z") });
    const dueSoon = commitment({ dueAt: new Date(NOW.getTime() + 12 * 60 * 60 * 1000) });
    const onTrack = commitment({ dueAt: new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000) });
    const staleLoop = openLoop({ freshness: new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000) });
    const freshLoop = openLoop({ freshness: new Date(NOW.getTime() - 60 * 1000) });

    const result = reconcileTemporalState({ commitments: [overdue, dueSoon, onTrack], openLoops: [staleLoop, freshLoop], now: NOW });

    expect(result.overdueCommitments.map((a) => a.commitment.id)).toEqual([overdue.id]);
    expect(result.dueSoonCommitments.map((a) => a.commitment.id)).toEqual([dueSoon.id]);
    expect(result.staleOpenLoops.map((a) => a.openLoop.id)).toEqual([staleLoop.id]);
  });

  it("never flags an already-FULFILLED Commitment as overdue, even with a past dueAt", () => {
    const fulfilled = commitment({ dueAt: new Date("2026-05-01T00:00:00.000Z"), status: "FULFILLED" });
    const result = reconcileTemporalState({ commitments: [fulfilled], openLoops: [], now: NOW });
    expect(result.overdueCommitments).toHaveLength(0);
  });

  it("never flags an already-RESOLVED OpenLoop as stale, even with old freshness", () => {
    const resolved = openLoop({ freshness: new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000), status: "RESOLVED" });
    const result = reconcileTemporalState({ commitments: [], openLoops: [resolved], now: NOW });
    expect(result.staleOpenLoops).toHaveLength(0);
  });
});
