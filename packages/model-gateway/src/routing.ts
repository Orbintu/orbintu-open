import { createIntelligenceCapability, QUALITY_REQUIREMENT_FLOOR } from "./capability.js";
import type { IntelligenceCapabilityProvider, IntelligenceRequest, IntelligenceResponse } from "./capability.js";
import { decisionFor, rankModels, selectReasoningProvider } from "./select.js";
import { classifyProviderFailure, isFallbackEligibleFailure } from "./failure.js";
import { AllProvidersFailedError } from "./fallback.js";
import type { ModelSelectionPolicy, ReasoningCandidate } from "./select.js";
import type { ModelCatalogEntry, ModelProfile } from "./catalog.js";
import type { ReasoningProvider, ReasoningProviderProfile, ReasoningRequest, ReasoningResult, RoutingDecision } from "./reasoning.js";
import { NoEligibleModelError } from "./errors.js";

export { NoEligibleModelError } from "./errors.js";

/**
 * INT-18 — Provider Routing Quality. `IntelligenceRequest` has carried
 * `qualityRequirement`/`costBudget`/`latencyBudgetMs`/`privacyRequirement`
 * since INT-02, but nothing anywhere in this package ever read them —
 * `createIntelligenceCapability` always ran against whichever single
 * `ReasoningProvider` the caller had already fixed in advance.
 * `createRoutedIntelligenceCapability` closes that gap: it is the real
 * "required capability -> candidate providers -> quality/cost/latency/
 * privacy -> selected provider" pipeline the frozen model calls for,
 * built entirely on `select.ts`'s already-real, deterministic
 * `selectReasoningProvider` — no new selection logic here, only a real
 * translation from `IntelligenceRequest`'s own fields into
 * `ReasoningSelectionRequirements`.
 *
 * `qualityRequirement` (`LOW`/`NORMAL`/`HIGH`) maps to a real numeric
 * `minQuality` floor (0 / 0.5 / 0.8) — a real, documented, fixed
 * translation, never learned or tuned by feel. `privacyRequirement`
 * `"SENSITIVE"` means the request may only route to a candidate whose
 * profile explicitly allows privacy-sensitive traffic
 * (`allowPrivacySensitive: true` on the selection call) — `"STANDARD"`
 * or omitted never grants that permission.
 *
 * When no candidate satisfies every requirement, this returns a real
 * `validation: {valid:false, error}` naming exactly why — never
 * silently falling back to some other candidate the request's own
 * requirements ruled out, and never throwing.
 */

export function createRoutedIntelligenceCapability(candidates: readonly ReasoningCandidate[]): IntelligenceCapabilityProvider {
  return {
    async run<T>(request: IntelligenceRequest<T>): Promise<IntelligenceResponse<T>> {
      const selected = selectReasoningProvider(candidates, {
        minQuality: request.qualityRequirement ? QUALITY_REQUIREMENT_FLOOR[request.qualityRequirement] : undefined,
        maxCost: request.costBudget,
        maxLatencyMs: request.latencyBudgetMs,
        allowPrivacySensitive: request.privacyRequirement === "SENSITIVE",
      });

      if (!selected) {
        return {
          providerMetadata: { name: "NO_CANDIDATE_SATISFIES_REQUIREMENTS" },
          latencyMs: 0,
          validation: {
            valid: false,
            error: `no candidate provider satisfies this request's requirements (qualityRequirement=${request.qualityRequirement ?? "none"}, costBudget=${request.costBudget ?? "none"}, latencyBudgetMs=${request.latencyBudgetMs ?? "none"}, privacyRequirement=${request.privacyRequirement ?? "none"})`,
          },
        };
      }

      return createIntelligenceCapability(selected.provider).run(request);
    },
  };
}


export interface ModelSelection {
  entry: ModelCatalogEntry;
  decision: RoutingDecision;
}

/**
 * A `ReasoningProvider` that chooses its supply per call. `rank` and `reasonWith` are exposed separately so the
 * scheduler (`scheduling-gate.ts`) can run the real order — rank → admit the SELECTED provider/model → call (→ on a
 * transient failure, admit and call the NEXT eligible model) — instead of admitting before it knows which model
 * will serve.
 */
export interface CatalogRoutedReasoningProvider extends ReasoningProvider {
  readonly catalog: readonly ModelProfile[];
  /** The primary selection. Throws `NoEligibleModelError`; never touches the network. */
  select(request: ReasoningRequest): ModelSelection;
  /** BACKEND-04e: every eligible selection, best first — the fallback order. Throws `NoEligibleModelError` when empty. */
  rank(request: ReasoningRequest): ModelSelection[];
  reasonWith(selection: ModelSelection, request: ReasoningRequest): Promise<ReasoningResult>;
  /** BACKEND-04e: record an observed failure of one selection (a RATE_LIMIT starts that model's cooldown). */
  reportFailure(selection: ModelSelection, error: unknown): void;
}

export function isCatalogRoutedReasoningProvider(provider: ReasoningProvider): provider is CatalogRoutedReasoningProvider {
  const p = provider as Partial<CatalogRoutedReasoningProvider>;
  return typeof p.rank === "function" && typeof p.reasonWith === "function";
}

export const CATALOG_ROUTER_NAME = "CATALOG_ROUTER";

/**
 * BACKEND-04e — ONE model serves each call; the next eligible model is tried only after a fallback-eligible failure
 * (`isFallbackEligibleFailure`: rate limit, timeout, server, network). Every candidate in `rank` already passed the
 * same lifecycle/capability/privacy/billing filters, so under ZERO_SPEND a fallback can only ever land on another
 * APPROVED FREE_DEVELOPMENT model — there is no paid or ineligible fallback path. `attempt` is where the caller puts
 * per-attempt work (the scheduler admits each attempt separately). A non-fallback failure (auth, bad request,
 * capacity, policy) is rethrown immediately. When every candidate failed transiently: the one error itself for a
 * single candidate, `AllProvidersFailedError` (every failure, in order) for several.
 */
export async function runWithFallback<T>(router: CatalogRoutedReasoningProvider, request: ReasoningRequest, attempt: (selection: ModelSelection) => Promise<T>): Promise<T> {
  const ranked = router.rank(request);
  const failures: { providerName: string; error: unknown }[] = [];
  const fallbackFrom: { provider: string; modelId: string; failure: string }[] = [];
  for (const candidate of ranked) {
    const selection = fallbackFrom.length ? { ...candidate, decision: { ...candidate.decision, fallbackFrom: [...fallbackFrom] } } : candidate;
    try {
      return await attempt(selection);
    } catch (error) {
      if (!isFallbackEligibleFailure(error)) throw error;
      router.reportFailure(selection, error);
      failures.push({ providerName: `${selection.decision.provider}/${selection.decision.modelId}`, error });
      fallbackFrom.push({ provider: selection.decision.provider, modelId: selection.decision.modelId, failure: classifyProviderFailure(error) });
    }
  }
  if (failures.length === 1) throw failures[0]!.error;
  throw new AllProvidersFailedError(failures);
}

export interface CatalogRouterOptions {
  /** How long a model that returned RATE_LIMIT is skipped (`RATE_LIMITED`). Default 60s. In-process only — never persisted as if it were a fact about the model. */
  rateLimitCooldownMs?: number;
  now?: () => number;
}

/**
 * BACKEND-04 (thin B) — the production routing path. Each call's `request.routing` (set by
 * `createIntelligenceCapability` from the caller's `IntelligenceRequest`) is matched against the catalog; the
 * selected entry's own, already-composed provider (billing gate + timeout + budget) serves it, and the decision is
 * attached to `metadata.routing`.
 *
 * With exactly one entry the router presents that entry's own `name`/`profile`, so everything keyed on them
 * (supplier display, readiness probes, invocation telemetry) is unchanged; with several it is `CATALOG_ROUTER` with
 * no single profile, and callers read the served provider/model from `metadata.routing` instead.
 */
export function createCatalogRoutedReasoningProvider(entries: readonly ModelCatalogEntry[], policy: ModelSelectionPolicy, options: CatalogRouterOptions = {}): CatalogRoutedReasoningProvider {
  const single = entries.length === 1 ? entries[0]! : undefined;
  const profile: ReasoningProviderProfile | undefined = single?.provider.profile;
  const now = options.now ?? Date.now;
  const cooldownMs = options.rateLimitCooldownMs ?? 60_000;
  const coolingUntil = new Map<string, number>();
  const keyOf = (p: { provider: string; modelId: string }) => `${p.provider}\u0000${p.modelId}`;

  const effectivePolicy: ModelSelectionPolicy = {
    ...policy,
    health: (p) => ((coolingUntil.get(keyOf(p)) ?? 0) > now() ? "RATE_LIMITED" : policy.health?.(p) ?? null),
  };

  const rank = (request: ReasoningRequest): ModelSelection[] => {
    const requirements = request.routing ?? {};
    const { ranked, rejected } = rankModels(entries, requirements, effectivePolicy);
    if (ranked.length === 0) throw new NoEligibleModelError(rejected);
    return ranked.map((entry, i) => ({ entry, decision: decisionFor(ranked, i, requirements, rejected) }));
  };

  const reasonWith = async (selection: ModelSelection, request: ReasoningRequest): Promise<ReasoningResult> => {
    const result = await selection.entry.provider.reason(request);
    return { ...result, metadata: { ...result.metadata, model: result.metadata?.model ?? selection.decision.modelId, routing: selection.decision } };
  };

  const router: CatalogRoutedReasoningProvider = {
    name: single ? single.provider.name : CATALOG_ROUTER_NAME,
    ...(profile ? { profile } : {}),
    catalog: entries.map((e) => e.profile),
    select: (request) => rank(request)[0]!,
    rank,
    reasonWith,
    reportFailure(selection, error) {
      if (classifyProviderFailure(error) === "RATE_LIMIT") coolingUntil.set(keyOf(selection.decision), now() + cooldownMs);
    },
    reason: async (request) => runWithFallback(router, request, (selection) => reasonWith(selection, request)),
  };
  return router;
}
