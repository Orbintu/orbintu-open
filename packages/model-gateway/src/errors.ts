import type { RoutingDecision } from "./reasoning.js";

/**
 * BACKEND-04e — the two "refused before any network call" errors, in one dependency-free module so the gate,
 * the router and `failure.ts` can all use them without an import cycle. Re-exported from their original modules
 * (`scheduling-gate.ts`, `routing.ts`) so no existing import changes.
 */

/**
 * Thrown BEFORE the underlying `provider.reason()` is ever called — no
 * network request happens when capacity is unavailable. Callers (the
 * durable job that triggered this call) are expected to catch this the
 * same way they already catch `RProviderFailure`/`BudgetExceededError`
 * and requeue with backoff — never to busy-wait for capacity, never to
 * hold a worker.
 */
export class NoInferenceCapacityError extends Error {
  constructor(public readonly reason: string) {
    super(`No inference capacity available (${reason})`);
    this.name = "NoInferenceCapacityError";
  }
}

/**
 * BACKEND-04 (thin B) — refused BEFORE admission and BEFORE any network call: no APPROVED catalog model satisfies
 * this request. Carries each candidate's first failed check (never a credential, never content). Classified
 * `POLICY_BLOCKED` by `failure.ts`, so every existing caller already treats it as recoverable (the Signal/Need stays
 * alive and is retried) — the honest "waiting for capability" outcome, never a paid or ineligible fallback.
 */
export class NoEligibleModelError extends Error {
  public readonly reason = "NO_ELIGIBLE_MODEL" as const;
  constructor(public readonly rejected: RoutingDecision["rejected"]) {
    super(`No eligible model for this request (${rejected.map((r) => `${r.provider}/${r.modelId}: ${r.reason}`).join("; ") || "catalog is empty"})`);
    this.name = "NoEligibleModelError";
  }
}
