import { signalResolutionAccuracy } from "../evaluation/index.js";
import { PERSONAL_SHADOW_REVIEW_ACTIONS, type PersonalShadowReviewAction, type PersonalShadowSessionEntry } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** "≥1-2 weeks" (the phase's own words) — first-guess, like every other numeric constant flagged elsewhere in this package's AGENTS.md: the lower bound of that range. Revisit once real usage exists. */
export const MINIMUM_OBSERVATION_WINDOW_DAYS = 7;

export interface PersonalShadowSessionSummary {
  totalRuns: number;
  actionCounts: Readonly<Record<PersonalShadowReviewAction, number>>;
  periodStart: string | null;
  periodEnd: string | null;
  /** Real elapsed days between the earliest and latest real `capturedAt` — 0 for an empty or single-entry session, never negative. */
  periodDays: number;
  /** True only once real entries actually span the phase's own "≥1-2 weeks" bar — never true for a burst of runs captured on the same day, no matter how many. */
  meetsMinimumObservationWindow: boolean;
  /** Reuses POR-16's own `signalResolutionAccuracy` unchanged — ACCEPT is a real reviewer confirmation the resolved category was correct. */
  signalResolutionAccuracy: number;
}

/**
 * POR-17 — real, deterministic aggregation over a real, caller-supplied
 * array of `{run, review}` pairs — this module measures nothing itself
 * and fabricates nothing; every number is a genuine count of genuine
 * real reviewer actions, same discipline as `evaluation/metrics.ts`
 * (POR-16), which this function reuses directly for
 * `signalResolutionAccuracy` rather than re-deriving the same ratio.
 *
 * `meetsMinimumObservationWindow` is the honest gate on the phase's own
 * "measure one person's real work over ≥1-2 weeks" ask: a real person
 * running this for a single burst of a hundred Signals in one sitting
 * does not satisfy it, no matter how many `totalRuns` that produces —
 * only real elapsed calendar time between the earliest and latest real
 * `capturedAt` does.
 */
export function summarizePersonalShadowSession(entries: readonly PersonalShadowSessionEntry[]): PersonalShadowSessionSummary {
  const actionCounts = Object.fromEntries(PERSONAL_SHADOW_REVIEW_ACTIONS.map((action) => [action, 0])) as Record<PersonalShadowReviewAction, number>;
  for (const entry of entries) {
    actionCounts[entry.review.action]++;
  }

  const capturedTimes = entries.map((entry) => new Date(entry.run.capturedAt).getTime()).sort((a, b) => a - b);
  const periodStart = capturedTimes.length > 0 ? new Date(capturedTimes[0]!).toISOString() : null;
  const periodEnd = capturedTimes.length > 0 ? new Date(capturedTimes[capturedTimes.length - 1]!).toISOString() : null;
  const periodDays = periodStart && periodEnd ? (new Date(periodEnd).getTime() - new Date(periodStart).getTime()) / DAY_MS : 0;

  return {
    totalRuns: entries.length,
    actionCounts,
    periodStart,
    periodEnd,
    periodDays,
    meetsMinimumObservationWindow: periodDays >= MINIMUM_OBSERVATION_WINDOW_DAYS,
    signalResolutionAccuracy: signalResolutionAccuracy({ total: entries.length, occurrences: actionCounts.ACCEPT }),
  };
}
