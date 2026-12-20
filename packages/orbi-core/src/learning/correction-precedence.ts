import { isSourceStrengthAtLeastAsStrong, type LearningCandidateStatus, type SourceStrength } from "@orbintu/domain";

export interface PriorCandidateSummary {
  id: string;
  sourceStrength: SourceStrength;
  status: LearningCandidateStatus;
}

export interface CorrectionPrecedenceInput {
  newSourceStrength: SourceStrength;
  /** Every existing candidate for the SAME (targetType, scope) — see
   * LearningCandidateRepository.listByTarget. */
  priorCandidates: readonly PriorCandidateSummary[];
}

export interface CorrectionPrecedenceResult {
  allowed: boolean;
  reason?: string;
  /** The prior candidate that blocks this one (REJECTED or PROMOTED, at
   * least as strong), when `allowed` is false. */
  blockedBy?: string;
  /** A weaker, currently-PROMOTED candidate this one should supersede,
   * when `allowed` is true and one exists. */
  toSupersede?: string;
}

/**
 * The structural half of "explicit correction overrides conflicting
 * learned state": a weaker or equal-strength candidate can never
 * silently override or re-propose past a prior REJECTED or currently
 * PROMOTED candidate in the same (targetType, scope). An
 * EXPLICIT_USER_CORRECTION always wins outright — "the explicit
 * correction wins immediately" — and if one is currently PROMOTED, this
 * says so it can be superseded, never left standing alongside a fresh
 * correction that contradicts it.
 *
 * This function does not know what "conflicting" means semantically (no
 * NLP, no comparison of `proposedChange` text) — for V0 it treats *any*
 * settled candidate in the same (targetType, scope) as the thing a new
 * one must be strong enough to move past. That is a deliberately blunt
 * approximation: it can block two candidates that don't actually
 * conflict, but it can never let a weak candidate quietly overturn a
 * strong settled one, which is the invariant that matters.
 */
export function checkCorrectionPrecedence(input: CorrectionPrecedenceInput): CorrectionPrecedenceResult {
  const promoted = input.priorCandidates.find((prior) => prior.status === "PROMOTED");

  if (input.newSourceStrength === "EXPLICIT_USER_CORRECTION") {
    return { allowed: true, toSupersede: promoted?.id };
  }

  const settled = input.priorCandidates.filter((prior) => prior.status === "REJECTED" || prior.status === "PROMOTED");
  // INTEL-10: "current explicit instruction > learned preference". A NEWER explicit decision (the person changing their mind) supersedes an earlier explicit decision in the same slot; only a stronger prior (an explicit CORRECTION) still blocks it.
  const blocking = settled.find((prior) => (input.newSourceStrength === "EXPLICIT_USER_DECISION" ? prior.sourceStrength === "EXPLICIT_USER_CORRECTION" : isSourceStrengthAtLeastAsStrong(prior.sourceStrength, input.newSourceStrength)));

  if (blocking) {
    return {
      allowed: false,
      blockedBy: blocking.id,
      reason: `Prior ${blocking.status.toLowerCase()} candidate ${blocking.id} has sourceStrength ${blocking.sourceStrength}, at least as strong as this candidate's ${input.newSourceStrength} — cannot silently override or re-propose past it`,
    };
  }

  return { allowed: true, toSupersede: promoted?.id };
}
