import type { RequirementCriticality } from "@orbintu/db";

/**
 * INT-14 — Adaptive Cognition Budget. Before this milestone,
 * `runSchedulerLoop`'s `maxIterations` was a single flat constant (12)
 * regardless of what Requirement was actually being worked — a
 * CRITICAL Requirement (where INT-13's real recursive revalidation is
 * most valuable, and getting it wrong is most costly) got exactly the
 * same ceiling as a LOW one. This is a real, deterministic function of
 * one real, already-persisted signal — `RequirementCriticality`
 * (PR02) — never a model's opinion of how much budget "feels right."
 *
 * Higher criticality gets a real, larger ceiling: more room for
 * INT-13's recursive R->B->I revalidation to run its course before
 * the loop gives up, since a CRITICAL Requirement is exactly where
 * "stop and revisit instead of verifying on stale Evidence" matters
 * most. Still bounded — this never grants an unlimited budget; it
 * only adjusts the existing flat ceiling within a small, fixed real
 * range.
 */
export interface CognitionBudgetInput {
  requirementCriticality: RequirementCriticality;
}

export const BASE_COGNITION_BUDGET = 12;

const CRITICALITY_BUDGET_MULTIPLIER: Readonly<Record<RequirementCriticality, number>> = {
  LOW: 0.75,
  NORMAL: 1,
  HIGH: 1.25,
  CRITICAL: 1.5,
};

export function computeCognitionBudget(input: CognitionBudgetInput): number {
  return Math.ceil(BASE_COGNITION_BUDGET * CRITICALITY_BUDGET_MULTIPLIER[input.requirementCriticality]);
}
