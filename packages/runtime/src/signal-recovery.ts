import type { EventRepository, EventRow } from "@orbintu/db";
import { handlePersonalRuntimeEvent, type PersonalRuntimeServiceDeps } from "./handle.js";
import type { PersonalRuntimeResult } from "./types.js";

/**
 * REAL-4S — saved-Signal recovery. A Signal accepted while intelligence was
 * unavailable stays saved and UNPROCESSED; this replays it — oldest first, under
 * its ORIGINAL idempotency key — once intelligence is available.
 *
 * Guarantees: idempotent (a processed event is never selected again), restart-safe
 * (the state is the event's own `processedAt`), no duplicate Need (Need creation
 * reuses the event's Need), no duplicate Requirement formation (that lives in the
 * portfolio cycle and is already guarded), and ORDER preserved: the pass STOPS at
 * the first Signal that still cannot be processed, so a later correction can never
 * overtake the earlier request it corrects.
 *
 * This proves the retry path only. It says nothing about a live provider.
 */
const INTERNAL_EVENT_TYPES = new Set(["NEED_SIGNAL", "PRODUCT_TELEMETRY", "PRODUCT_CORRECTION", "NEED_CONTROL", "OBSERVATION_INVOCATION", "EXECUTION_ENVIRONMENT", "REALITY_RUN", "REALITY_REVIEW", "REQUIREMENTS_REFORMED", "R_PROPOSAL", "R_REDUCER_RESULT", "NEED_REOPENED"]);

export interface PendingSignal { eventId: string; text: string; receivedAt: string; type: string }

const textOf = (e: EventRow): string | undefined => { const t = (e.payload as { rawSignalText?: unknown } | null)?.rawSignalText; return typeof t === "string" && t.trim().length > 0 ? t : undefined; };

/** Saved Signals that have not been processed yet, oldest first. */
export async function listPendingSignals(events: Pick<EventRepository, "listByWorkspace">, workspaceId: string): Promise<PendingSignal[]> {
  return (await events.listByWorkspace(workspaceId))
    .filter((e) => !e.processedAt && !INTERNAL_EVENT_TYPES.has(e.type) && textOf(e) !== undefined)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
    .map((e) => ({ eventId: e.id, text: textOf(e)!, receivedAt: e.occurredAt.toISOString(), type: e.type }));
}

export interface ReplayReport { /** Set when the pass was skipped because the semantic supplier was not READY; nothing was attempted and nothing was lost. */ skipped?: "SUPPLIER_NOT_READY"; attempted: number; processed: number; stillPending: number; stoppedAt: string | null; results: Array<{ eventId: string; state: PersonalRuntimeResult["state"]; needId?: string }> }

export async function replayPendingSignals(deps: PersonalRuntimeServiceDeps & { events: PersonalRuntimeServiceDeps["events"] & Pick<EventRepository, "listByWorkspace"> }, workspaceId: string, options: { limit?: number; /** SOV-0: replay only when the semantic supplier can answer right now (e.g. a local model is MODEL_READY). */ ready?: () => Promise<boolean> } = {}): Promise<ReplayReport> {
  const all = (await deps.events.listByWorkspace(workspaceId))
    .filter((e) => !e.processedAt && !INTERNAL_EVENT_TYPES.has(e.type) && textOf(e) !== undefined)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
  const report: ReplayReport = { attempted: 0, processed: 0, stillPending: all.length, stoppedAt: null, results: [] };
  if (all.length > 0 && options.ready && !(await options.ready().catch(() => false))) return { ...report, skipped: "SUPPLIER_NOT_READY" };
  for (const e of all.slice(0, options.limit ?? 50)) {
    const { rawSignalText: _t, ...rest } = (e.payload ?? {}) as Record<string, unknown>; void _t;
    report.attempted += 1;
    const result = await handlePersonalRuntimeEvent(deps, {
      workspaceId, userId: e.userId ?? undefined, type: e.type, source: e.source, description: e.description ?? undefined, relatedNeedId: e.relatedNeedId ?? undefined,
      rawSignalText: textOf(e)!, payload: Object.keys(rest).length ? rest : undefined, idempotencyKey: e.idempotencyKey, occurredAt: e.occurredAt,
    });
    report.results.push({ eventId: e.id, state: result.state, needId: result.needId });
    if (result.state === "FAILED_RECOVERABLY") { report.stoppedAt = e.id; break; } // never let a later Signal overtake one that could not be processed
    report.processed += 1; report.stillPending -= 1;
  }
  return report;
}
