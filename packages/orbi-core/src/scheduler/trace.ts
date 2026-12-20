import type { SchedulerAction, SchedulerRunResult } from "./types.js";

/**
 * INT-19 — Intelligence Trace. A real, ordered, human-readable
 * narrative built entirely from `SchedulerRunResult`'s own
 * already-real fields (`steps[].action`/`.reason`/`.gaps`,
 * `terminationReason`) — never a new fact, never a model call, never
 * anything a human/future dashboard (INT-27) couldn't already derive
 * by reading `steps` directly. Exists because the raw `steps` array is
 * real but not narrative: this renders it into something a human
 * reviewing "what actually happened and why" for one real
 * O<->R/B/I run can read directly, including INT-13's real recursive
 * revalidation passes called out explicitly rather than looking like
 * an ordinary first RUN_R.
 */
export interface IntelligenceTraceEntry {
  step: number;
  action: SchedulerAction;
  /** True exactly when this step's own real gaps flagged INT-13's semantic-revalidation trigger — a genuine second (or later) RUN_R, never a first pass. */
  isRecursiveRevalidation: boolean;
  narrative: string;
}

export function buildIntelligenceTrace(result: SchedulerRunResult): IntelligenceTraceEntry[] {
  return result.steps.map((step) => {
    const isRecursiveRevalidation = step.gaps.semanticRevalidationRequired;
    return {
      step: step.iteration,
      action: step.action,
      isRecursiveRevalidation,
      narrative: isRecursiveRevalidation
        ? `Step ${step.iteration}: ${step.action} — real Evidence changed since R last ran this call; revisiting (${step.reason})`
        : `Step ${step.iteration}: ${step.action} — ${step.reason}`,
    };
  });
}

/**
 * One real sentence summarizing the whole run — total real step count,
 * how it terminated, and how many of those steps were genuine INT-13
 * recursive revalidation passes (0 for a run that never needed one).
 */
export function summarizeIntelligenceTrace(result: SchedulerRunResult): string {
  const recursiveRevalidationCount = result.steps.filter((step) => step.gaps.semanticRevalidationRequired).length;
  const recursionClause = recursiveRevalidationCount > 0 ? `, including ${recursiveRevalidationCount} real semantic-revalidation RUN_R pass(es)` : "";
  return `${result.steps.length} step(s), terminated ${result.terminationReason}${recursionClause}.`;
}
