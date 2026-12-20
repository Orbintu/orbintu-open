import type { InformationGatherResult, InformationProvider } from "./information-provider.js";
import type { InformationRequirement } from "./types.js";

/**
 * INT-11 — Real I Retrieval Loop. Turns a real, planned
 * `InformationRequirement[]` (INT-10) into real provider calls — one
 * per requirement, sending the requirement's own real `question` text
 * as the gather description, never a bare control-state label (the
 * same context-blindness class of fix INT-03/INT-07 already made for
 * R/B).
 *
 * Deliberately does not decide *where* to retrieve from: resolving a
 * requirement to a concrete `RetrievalContext`
 * (`i/retrieval/provider.ts`'s `{source:"FILE",path}` /
 * `{source:"WEB",url}`) is real, caller-specific policy — this
 * package has no opinion on which Resource satisfies which
 * requirement (that composition is `@orbintu/resources`'
 * `selectTrustedResources` plus a real caller-side lookup, not
 * something to guess at here). A requirement with no resolvable
 * context is honestly marked `UNRESOLVABLE_CONTEXT`, never silently
 * skipped or retried against an arbitrary source.
 *
 * A single requirement's provider failure never aborts the rest of
 * the loop — each item's real outcome is recorded independently.
 * Never persists a gathered result as Evidence itself; that remains
 * the caller's job via `@orbintu/db`'s `EvidenceRepository`, exactly
 * as `createInformationPort` already treats `knownEvidence` as a
 * separate, real, pre-existing concern from *gathering new* Evidence.
 */
export type RetrievalLoopItemStatus = "GATHERED" | "UNRESOLVABLE_CONTEXT" | "PROVIDER_ERROR";

export interface RetrievalLoopItem {
  requirement: InformationRequirement;
  status: RetrievalLoopItemStatus;
  result?: InformationGatherResult;
  error?: string;
}

export interface RunInformationRetrievalLoopOptions {
  resolveRetrievalContext: (requirement: InformationRequirement) => Record<string, unknown> | undefined;
  /** A real, bounded ceiling on how many requirements one loop run will attempt — mirrors INT-06/INT-10's own bounded-list discipline. Defaults to attempting every supplied requirement. */
  maxRequirements?: number;
}

export async function runInformationRetrievalLoop(
  requirements: readonly InformationRequirement[],
  provider: InformationProvider,
  options: RunInformationRetrievalLoopOptions,
): Promise<RetrievalLoopItem[]> {
  const bounded = requirements.slice(0, options.maxRequirements ?? requirements.length);
  const items: RetrievalLoopItem[] = [];

  for (const requirement of bounded) {
    const context = options.resolveRetrievalContext(requirement);
    if (context === undefined) {
      items.push({ requirement, status: "UNRESOLVABLE_CONTEXT" });
      continue;
    }

    try {
      const result = await provider.gather({ description: requirement.question, context });
      items.push({ requirement, status: "GATHERED", result });
    } catch (error) {
      items.push({ requirement, status: "PROVIDER_ERROR", error: error instanceof Error ? error.message : String(error) });
    }
  }

  return items;
}
