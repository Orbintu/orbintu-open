import type { LearningCandidateRow } from "@orbintu/db";
import { WorkPatternSchema, type NeedStatus, type RequirementStatus, type WorkPattern } from "@orbintu/domain";

export interface CurrentRealityCheck {
  requirementStatus?: RequirementStatus;
  needStatus?: NeedStatus;
  /** INT-26: the real, current Requirement's own description — optional, and checked only when supplied, so every pre-INT-26 caller that omits it keeps its exact prior behavior. When present, used for a real, mechanical cross-domain relevance check against the pattern's own `trigger` text (see `matchesPatternDomain` below). */
  requirementDescription?: string;
}

// Same blunt, mechanical token-overlap discipline as
// @orbintu/orbi-core's b/registry-provider.ts — minimum length 4 as a
// stopword filter, no real NLP. Deliberately duplicated rather than
// shared: this is a handful of lines, not worth a cross-module
// dependency for.
function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 3);
}

/**
 * INT-26 — Cross-Domain Generalization Test. Before this milestone,
 * `validateWorkPatternApplicability`'s own `pattern` parameter was
 * unused (`_pattern`) — the function checked only generic
 * Requirement/Need *status*, never whether the pattern's own real
 * `trigger` actually has anything to do with the Requirement it would
 * reuse against. A lint-fix WorkPattern would report itself
 * "applicable" to an entirely unrelated deploy-rollback Requirement in
 * the same scope, as long as neither was already resolved/closed —
 * a genuine cross-domain generalization failure. This is a real,
 * mechanical relevance check, same discipline as B's own
 * token-overlap matching: no real overlap between the pattern's
 * `trigger` and the current Requirement's real `description` means
 * the pattern's domain doesn't match, and reuse is blocked.
 */
function matchesPatternDomain(trigger: string, requirementDescription: string): boolean {
  const triggerTokens = new Set(tokenize(trigger));
  return tokenize(requirementDescription).some((token) => triggerTokens.has(token));
}

export interface WorkPatternApplicability {
  applicable: boolean;
  reason: string;
}

const RESOLVED_REQUIREMENT_STATUSES: readonly RequirementStatus[] = ["VERIFIED", "NOT_APPLICABLE"];
const CLOSED_NEED_STATUSES: readonly NeedStatus[] = ["COMPLETED", "CANCELLED"];

/**
 * "Reuse always requires validating current reality first." A WorkPattern
 * describes what usually happens, never what is currently true — it is
 * an acceleration hint, not an executable authority grant. This function
 * is the mechanical check that stands between "a pattern exists" and
 * "this pattern applies right now": if the Requirement it would act on
 * is already resolved, or the Need is already closed, the pattern's
 * trigger condition no longer holds and reuse must not proceed.
 *
 * Deliberately does not decide *what* to do with the pattern (form Work,
 * suggest a Resource, ...) — only whether reusing it at all is still
 * warranted given real, current state.
 */
export function validateWorkPatternApplicability(
  pattern: WorkPattern,
  current: CurrentRealityCheck,
): WorkPatternApplicability {
  if (current.requirementStatus && RESOLVED_REQUIREMENT_STATUSES.includes(current.requirementStatus)) {
    return {
      applicable: false,
      reason: `Requirement is already ${current.requirementStatus} — the pattern's trigger condition no longer holds`,
    };
  }

  if (current.needStatus && CLOSED_NEED_STATUSES.includes(current.needStatus)) {
    return {
      applicable: false,
      reason: `Need is already ${current.needStatus} — reuse would act on stale reality`,
    };
  }

  if (current.requirementDescription !== undefined && !matchesPatternDomain(pattern.trigger, current.requirementDescription)) {
    return {
      applicable: false,
      reason: `Pattern trigger ("${pattern.trigger}") does not real-word-overlap this Requirement's description — likely a different domain of work, not a genuine cross-domain match`,
    };
  }

  return { applicable: true, reason: "current reality still matches the pattern's trigger condition" };
}

/** `null` for any row whose `proposedChange` isn't a valid, current WorkPattern — a defensive read, never a throw, same discipline as `parseCapabilityBelief`/`parseFieldOperatingModel`. */
export function parseWorkPattern(row: Pick<LearningCandidateRow, "targetType" | "proposedChange">): WorkPattern | null {
  if (row.targetType !== "WORK_PATTERN") return null;
  try {
    const parsed = WorkPatternSchema.safeParse(JSON.parse(row.proposedChange));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
