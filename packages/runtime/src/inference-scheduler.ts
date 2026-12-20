import type { InferenceAdmissionLimits, InferenceAdmissionRepository } from "@orbintu/db";
import { createSchedulingGatedReasoningProvider, type InferenceSchedulerController, type ReasoningProvider } from "@orbintu/model-gateway";

export type { InferenceAdmissionLimits } from "@orbintu/db";

/**
 * BACKEND-04c (Phase 3F) — the one real `deps.scheduler` shape every
 * real R call site in `@orbintu/runtime` wants, factored out of
 * `requirement-formation.ts` (its original, sole owner) so
 * `work-formation.ts` and `portfolio-cycle.ts`'s own direct
 * `createStructuredReasoningPort` calls can opt into the exact same
 * admission gate instead of each hand-rolling an equivalent inline
 * type. Optional everywhere it's used — omitted = the exact prior,
 * unscheduled behavior.
 */
export interface InferenceSchedulerOption {
  admissions: Pick<InferenceAdmissionRepository, "tryAdmit" | "release" | "renew">;
  /** Resolved by the caller from the workspace owner — never trusted from a request payload, never looked up here. */
  userId?: string | null;
  limits: InferenceAdmissionLimits;
  leaseMs?: number;
}

const DEFAULT_ADMISSION_LEASE_MS = 120_000;

export interface InferenceOperationContext {
  /** Idempotency key — the SAME real operation (e.g. a retried job) delivered twice must reuse this exact id, never generate a fresh one per attempt. */
  operationId: string;
  workspaceId: string;
  /** Resolved from the workspace owner at the real call site — never trusted from a request payload. */
  userId?: string | null;
  provider: string;
  model?: string | null;
  /** Default 120s — matches `LOCAL`'s live-call timeout default (`@orbintu/model-gateway`'s `live.ts`), since a real inference call is the same order of magnitude of latency this lease needs to outlive. */
  leaseMs?: number;
  limits: InferenceAdmissionLimits;
}

/**
 * BACKEND-04c (Phase 3) — the real, Postgres-backed
 * `InferenceSchedulerController` `@orbintu/model-gateway`'s
 * `createSchedulingGatedReasoningProvider` expects. Bridges that
 * package's abstract, dependency-free interface to
 * `@orbintu/db`'s `InferenceAdmissionRepository` — this is the one
 * place in the whole repository allowed to know both packages at once
 * for this concern (`@orbintu/model-gateway` itself stays
 * dependency-free, same discipline its own AGENTS.md already
 * establishes for the billing gate).
 */
export function createInferenceSchedulerController(admissions: Pick<InferenceAdmissionRepository, "tryAdmit" | "release" | "renew">, ctx: InferenceOperationContext): InferenceSchedulerController {
  const leaseMs = ctx.leaseMs ?? DEFAULT_ADMISSION_LEASE_MS;
  return {
    // BACKEND-04: `target` is the provider/model the catalog router selected for THIS call (select → admit → call), so
    // per-provider/per-model capacity is charged to the model that will actually serve it. Tenant attribution
    // (workspace/user) is always this controller's own context — never taken from the target.
    async tryAdmit(target) {
      const result = await admissions.tryAdmit({
        operationId: ctx.operationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        provider: target?.provider ?? ctx.provider,
        model: target ? (target.model ?? null) : ctx.model,
        leaseMs,
        limits: ctx.limits,
      });
      if (!result.admitted) return { admitted: false, reason: result.reason };
      return {
        admitted: true,
        admission: {
          release: () => admissions.release(result.admission.id),
          renew: () => admissions.renew(result.admission.id, leaseMs),
        },
      };
    },
  };
}

/**
 * Convenience: wraps a real `ReasoningProvider` with the real,
 * DB-backed scheduler gate in one call — what every real call site
 * (`requirement-formation.ts` etc.) actually wants, rather than
 * composing `createInferenceSchedulerController` +
 * `createSchedulingGatedReasoningProvider` separately at every site.
 */
export function scheduleReasoningProvider(provider: ReasoningProvider, admissions: Pick<InferenceAdmissionRepository, "tryAdmit" | "release" | "renew">, ctx: InferenceOperationContext): ReasoningProvider {
  return createSchedulingGatedReasoningProvider(provider, createInferenceSchedulerController(admissions, ctx));
}

/**
 * BACKEND-04 — the one env reading of the scheduler's opt-in limits, shared by `apps/worker` and `apps/api` (moved
 * here from the worker, its original sole owner, so the API's inline Signal resolution is admitted under the SAME
 * limits instead of bypassing the scheduler). No `ORBINTU_INFERENCE_MAX_ACTIVE_PER_*` set at all = `undefined`, the
 * exact prior (unscheduled) behavior; any one set activates the scheduler with every other dimension unbounded.
 */
export function inferenceSchedulerLimitsFromEnv(env: Record<string, string | undefined> = process.env): { limits: InferenceAdmissionLimits; leaseMs?: number } | undefined {
  const parseNumber = (raw: string | undefined): number | undefined => (raw === undefined || raw.trim() === "" ? undefined : Number(raw));
  const limits = {
    maxActivePerUser: parseNumber(env.ORBINTU_INFERENCE_MAX_ACTIVE_PER_USER),
    maxActivePerWorkspace: parseNumber(env.ORBINTU_INFERENCE_MAX_ACTIVE_PER_WORKSPACE),
    maxActivePerProvider: parseNumber(env.ORBINTU_INFERENCE_MAX_ACTIVE_PER_PROVIDER),
    maxActivePerModel: parseNumber(env.ORBINTU_INFERENCE_MAX_ACTIVE_PER_MODEL),
  };
  if (Object.values(limits).every((v) => v === undefined)) return undefined;
  return { limits, leaseMs: parseNumber(env.ORBINTU_INFERENCE_ADMISSION_LEASE_MS) };
}
