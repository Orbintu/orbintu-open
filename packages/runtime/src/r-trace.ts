import type { EventRepository } from "@orbintu/db";
import type { RInvocationTrace } from "@orbintu/orbi-core";
import type { ContextDiagnostics } from "./context-activation.js";

/**
 * REAL-1 — the smallest persistence semantic evaluation needs, as
 * append-only events (no new table, no migration): what R was given
 * (context reference ids + why), which provider/model answered (with the
 * persisted invocation id), the EXACT structured proposal (never provider
 * prose, never the credential, never the prompt text), and — separately —
 * what the reducers did with it. The original proposal is never rewritten:
 * a later human correction is another event.
 */
export const R_PROPOSAL_EVENT = "R_PROPOSAL";
export const R_REDUCER_RESULT_EVENT = "R_REDUCER_RESULT";

export interface RTraceContext {
  events: Pick<EventRepository, "createIdempotent" | "markProcessed">;
  workspaceId: string;
  needId: string;
  requirementId?: string;
  /** What produced this call (initial requirement formation vs the scheduler's RUN_R). */
  purpose: "REQUIREMENT_FORMATION" | "REQUIREMENT_REFORMATION" | "SCHEDULER_RUN_R";
  diagnostics?: ContextDiagnostics;
}

let seq = 0;
/** Persists one provider attempt. Returns the event id (used to link the reducer result). */
export async function persistRTrace(ctx: RTraceContext, trace: RInvocationTrace): Promise<string> {
  const key = `r-proposal:${trace.providerInvocationId ?? `${ctx.needId}:${Date.now()}:${++seq}:${Math.random().toString(36).slice(2)}`}`;
  const { event } = await ctx.events.createIdempotent({
    workspaceId: ctx.workspaceId, type: R_PROPOSAL_EVENT, source: "R", description: `R ${trace.outcome}`, relatedNeedId: ctx.needId, relatedRequirementId: ctx.requirementId ?? null,
    payload: {
      purpose: ctx.purpose, outcome: trace.outcome, failureKind: trace.failureKind ?? null, validationError: trace.validationError ?? null, attempt: trace.attempt,
      // CLOUD-MODEL-02: `provenance` = the provider's own credential-free supplier record (remote worker id, served model, fallback, timings) — lets a gate verify WHO answered from the record itself.
      provider: { name: trace.providerName, model: trace.model ?? null, requestId: trace.requestId ?? null, finishReason: trace.finishReason ?? null, invocationId: trace.providerInvocationId ?? null, provenance: trace.providerProvenance ?? null },
      usage: trace.usage ?? null, costEstimate: trace.costEstimate ?? null, latencyMs: trace.latencyMs, promptLength: trace.promptLength,
      context: { refs: trace.contextRefs, diagnostics: ctx.diagnostics ?? null },
      proposal: trace.proposal ?? null,
      // SOV-0B: what the model was given (no content) and what the validator did with its answer.
      contextManifest: trace.contextManifest ?? null,
      validation: trace.validation ?? null,
      // BACKEND-05: what the reality-contract fail-safe changed (codes + short excerpts) — so an evaluation can see how often the guard, not the model, produced the final shape.
      realityContractFindings: trace.realityContractFindings ?? null,
      // Bounded-correction telemetry (closed vocabulary, no content): why this attempt was sent back, and how many corrections the final answer needed.
      correction: trace.correction ?? null,
      correctionsUsed: trace.correctionsUsed ?? null,
    },
    provenance: { source: "SYSTEM", sourceRef: `r:${trace.providerName}`, capturedAt: new Date().toISOString() }, idempotencyKey: key, occurredAt: new Date().toISOString(),
  });
  await ctx.events.markProcessed(event.id).catch(() => undefined);
  return event.id;
}

/** What the reducers did with a proposal (requirements formed, demand compiled) — linked to, never merged into, the proposal. */
export async function persistReducerResult(ctx: Pick<RTraceContext, "events" | "workspaceId" | "needId" | "requirementId">, proposalEventId: string | undefined, result: Record<string, unknown>): Promise<void> {
  const { event } = await ctx.events.createIdempotent({
    workspaceId: ctx.workspaceId, type: R_REDUCER_RESULT_EVENT, source: "O", description: "Reducer result for an R proposal", relatedNeedId: ctx.needId, relatedRequirementId: ctx.requirementId ?? null,
    payload: { proposalEventId: proposalEventId ?? null, ...result }, provenance: { source: "SYSTEM", sourceRef: "o:reduce-r", capturedAt: new Date().toISOString() },
    idempotencyKey: `r-reduced:${proposalEventId ?? `${ctx.needId}:${Date.now()}:${++seq}`}:${ctx.requirementId ?? "need"}`, occurredAt: new Date().toISOString(),
  });
  await ctx.events.markProcessed(event.id).catch(() => undefined);
}
