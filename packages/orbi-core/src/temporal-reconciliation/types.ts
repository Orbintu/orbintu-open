import type { CommitmentRow, OpenLoopRow } from "@orbintu/db";

/**
 * POR-10 — Temporal Reconciliation. Real, closed classifications —
 * never a probability, never an ML-tuned "urgency score." A
 * Commitment with no real `dueAt` is honestly `NO_DEADLINE`, never
 * silently treated as `ON_TRACK`.
 */
export type CommitmentUrgency = "OVERDUE" | "DUE_SOON" | "ON_TRACK" | "NO_DEADLINE";

export interface CommitmentUrgencyAssessment {
  commitment: CommitmentRow;
  urgency: CommitmentUrgency;
  reason: string;
}

export type OpenLoopFreshnessStatus = "FRESH" | "STALE";

export interface OpenLoopFreshnessAssessment {
  openLoop: OpenLoopRow;
  status: OpenLoopFreshnessStatus;
  ageMs: number;
  reason: string;
}

export interface TemporalReconciliationResult {
  overdueCommitments: readonly CommitmentUrgencyAssessment[];
  dueSoonCommitments: readonly CommitmentUrgencyAssessment[];
  staleOpenLoops: readonly OpenLoopFreshnessAssessment[];
  rationale: string;
}
