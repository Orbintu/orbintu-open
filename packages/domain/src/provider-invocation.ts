import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

/**
 * A closed vocabulary of *why* a real reasoning-provider call did not
 * succeed, matching `@orbintu/model-gateway`'s own real error classes
 * (`NoProviderConfiguredError`, `ReasoningTimeoutError`,
 * `BudgetExceededError`, `AllProvidersFailedError`) plus `PROVIDER_ERROR`
 * as the honest catch-all for any other thrown error — never a guess at
 * *which* provider-specific failure occurred beyond what was actually
 * thrown. `NONE` means the call succeeded.
 */
export const ProviderInvocationFailureClassSchema = z.enum([
  "NONE",
  "NO_PROVIDER_CONFIGURED",
  "TIMEOUT",
  "BUDGET_EXCEEDED",
  "ALL_PROVIDERS_FAILED",
  "PROVIDER_ERROR",
]);
export type ProviderInvocationFailureClass = z.infer<typeof ProviderInvocationFailureClassSchema>;

/**
 * A real, persisted audit record of one real call through
 * `@orbintu/model-gateway`'s `ReasoningProvider` boundary — PR49's
 * observability/cost half. Deliberately does not store `prompt`/
 * `content`/`raw` — "do not log secrets/full private content
 * unnecessarily" — only `promptLength`, a safe metadata fact useful for
 * cost/latency correlation without capturing what was actually asked or
 * answered. `costEstimate`/`latencyMs` are real, measured facts (the
 * former provider-reported per `ReasoningResult.costEstimate`, the
 * latter wall-clock measured by the caller), never estimated ahead of
 * the call. `traceId` correlates this invocation with whatever
 * consequential decision triggered it (a Need, an O iteration) when the
 * caller supplies one; absent when no correlating context exists yet.
 */
export const ProviderInvocationSchema = z
  .object({
    id: IdSchema,
    traceId: z.string().min(1).optional(),
    needRef: IdSchema.optional(),
    providerName: z.string().min(1),
    promptLength: z.number().int().nonnegative(),
    succeeded: z.boolean(),
    failureClass: ProviderInvocationFailureClassSchema,
    costEstimate: z.number().nonnegative().optional(),
    latencyMs: z.number().int().nonnegative(),
    occurredAt: TimestampSchema,
  })
  .strict();
export type ProviderInvocation = z.infer<typeof ProviderInvocationSchema>;
