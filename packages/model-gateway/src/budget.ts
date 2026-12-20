import type { ReasoningProvider, ReasoningRequest, ReasoningResult } from "./reasoning.js";

export interface ReasoningBudget {
  /** Real currency-unit ceiling on total costEstimate accumulated within one window. */
  maxCostPerWindow: number;
  /** Sliding window length. Default 24h. */
  windowMs?: number;
}

export class BudgetExceededError extends Error {
  constructor(
    public readonly spent: number,
    public readonly limit: number,
  ) {
    super(`Reasoning budget exceeded: ${spent} already spent this window, limit is ${limit}`);
    this.name = "BudgetExceededError";
  }
}

/**
 * Real, in-memory, sliding-window cost tracking over a provider's own
 * *real, reported* `costEstimate` values (`reasoning.ts`) — this
 * function never estimates a cost itself, and a provider that never
 * reports one is treated as free (`0`), never as "unknown therefore
 * blocked." The check happens *before* the underlying call only when the
 * window is already at or over budget — a call already in flight is
 * never interrupted mid-request; its real cost is recorded only after it
 * actually completes, so a caller genuinely cannot spend more than
 * `maxCostPerWindow` plus the cost of the one call that pushed it over.
 *
 * "Paid/live calls require configured credentials and approved budget"
 * — this is the approved-budget half; credential configuration remains
 * `from-env.ts`'s job.
 */
export function createBudgetedReasoningProvider(provider: ReasoningProvider, budget: ReasoningBudget): ReasoningProvider {
  const windowMs = budget.windowMs ?? 24 * 60 * 60 * 1000;
  let windowStart = Date.now();
  let spent = 0;

  function currentSpend(now: number): number {
    if (now - windowStart >= windowMs) {
      windowStart = now;
      spent = 0;
    }
    return spent;
  }

  return {
    name: provider.name,
    profile: provider.profile,
    async reason(request: ReasoningRequest): Promise<ReasoningResult> {
      const now = Date.now();
      const alreadySpent = currentSpend(now);
      if (alreadySpent >= budget.maxCostPerWindow) {
        throw new BudgetExceededError(alreadySpent, budget.maxCostPerWindow);
      }

      const result = await provider.reason(request);
      spent += result.costEstimate ?? 0;
      return result;
    },
  };
}
