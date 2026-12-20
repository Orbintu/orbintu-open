import type { DecisionUrgency } from "@orbintu/domain";

/** A real candidate for the human's attention — not yet persisted; the caller decides whether/how to persist it based on this module's verdict. */
export interface NotificationCandidate {
  needId: string;
  requirementId?: string;
  summary: string;
  urgency: DecisionUrgency;
  requiresDecision: boolean;
  canBeBatched: boolean;
}

/** Real, observable facts about how much attention has already been spent — this module reads it, never tracks or persists it itself. */
export interface AttentionState {
  interruptionsToday: number;
  lastInterruptionAt?: Date;
}

export interface InterruptionBudget {
  maxPerDay: number;
  minGapMs: number;
}

export interface QuietPeriod {
  /** 0-23, in whatever timezone the caller's `now` is expressed in — this module does no timezone conversion of its own. */
  startHour: number;
  endHour: number;
}

export const ATTENTION_ACTIONS = ["SURFACE_NOW", "QUEUE_FOR_BATCH", "SUPPRESS_ORBI_HANDLES", "DEFER_QUIET_PERIOD"] as const;
export type AttentionAction = (typeof ATTENTION_ACTIONS)[number];

export interface AttentionDecision {
  action: AttentionAction;
  reason: string;
}

export interface AttentionEvaluationContext {
  state: AttentionState;
  budget: InterruptionBudget;
  quietPeriod?: QuietPeriod;
  now?: Date;
}
