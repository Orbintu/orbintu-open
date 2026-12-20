import type { NotificationCandidate } from "./types.js";

export interface BatchableDecision {
  candidates: readonly NotificationCandidate[];
  batchReason: string;
}

/**
 * Groups queued candidates into one real batch — deliberately not
 * smart grouping by topic/similarity (that would be exactly the kind of
 * fake-intelligence content judgment this codebase has consistently
 * declined to invent without real infrastructure to back it). All
 * queued, batchable candidates surface together the next time it's
 * appropriate; anything not batchable stays its own single-item "batch"
 * so it is never silently merged into a group it wasn't marked safe for.
 */
export function batchQueuedDecisions(candidates: readonly NotificationCandidate[]): BatchableDecision[] {
  const batchable = candidates.filter((candidate) => candidate.canBeBatched);
  const standalone = candidates.filter((candidate) => !candidate.canBeBatched);

  const batches: BatchableDecision[] = standalone.map((candidate) => ({
    candidates: [candidate],
    batchReason: "not marked safe to batch — surfaced on its own",
  }));

  if (batchable.length > 0) {
    batches.push({ candidates: batchable, batchReason: `${batchable.length} batchable item(s) grouped into one surfacing` });
  }

  return batches;
}
