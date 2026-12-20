import type { NeedRow } from "@orbintu/db";
import type { UpcomingItem } from "../portfolio/types.js";

/**
 * POR-08 — Portfolio O Governor. `Need`-level O (the existing
 * `o-control`/`scheduler` modules) continues to govern RBI/work for
 * one Need at a time, unchanged. This is the real, additive layer
 * *above* it — never a new independent agent, just a pure function
 * deciding which of the Portfolio's many real Needs should actually
 * receive a real `runSchedulerLoop` cycle this round, under a real,
 * bounded attention/compute budget, mirroring INT-14's own adaptive
 * cognition budget discipline one level up (per-Need budget vs.
 * cross-Need budget).
 *
 * "What decisions can be batched" / "what requires user attention"
 * are deliberately NOT reimplemented here — `attention/`'s own
 * `decideAttention`/`batchQueuedDecisions` already answer those
 * real questions per notification candidate; this module only
 * decides Need-processing allocation and real deadline-conflict
 * detection, the two real cross-Need questions nothing else answers.
 */
export interface DeadlineConflict {
  /** Two or more real upcoming items whose real wakeAt values fall within the same real conflict window. */
  items: readonly UpcomingItem[];
}

export interface PortfolioGovernanceDecision {
  /** A real, bounded subset of actionable Needs (needsYou first, then working) to actually process this cycle. */
  needsToProcess: readonly NeedRow[];
  /** The real remainder of actionable Needs, correctly deferred to a later cycle by the same real budget. */
  needsDeferred: readonly NeedRow[];
  /** Blocked ∪ waiting Needs — correctly left alone; processing them would be wasted compute, not attention allocation. */
  needsAsleep: readonly NeedRow[];
  deadlineConflicts: readonly DeadlineConflict[];
  rationale: string;
}
