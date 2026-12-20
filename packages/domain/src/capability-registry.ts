import { z } from "zod";
import { IdSchema } from "./common.js";
import { ActionRiskLevelSchema } from "./action-risk.js";

/**
 * A closed, first-guess vocabulary for what *kind* of execution capacity
 * exists — provider-independent by construction: nothing here names a
 * vendor, a model, or a tool. B requests capabilities by kind; NTU
 * chooses the concrete implementation only inside a TaskCapsule's
 * already-permitted constraints (see `CapabilityRegistryEntry.providerRef`'s
 * own doc comment) — this vocabulary never itself grants that choice.
 */
export const CapabilityKindSchema = z.enum([
  "REASONING",
  "CODING",
  "BROWSER",
  "REPOSITORY_READ",
  "REPOSITORY_WRITE",
  "HTTP_RETRIEVAL",
  "VERIFICATION",
  "HUMAN_JUDGMENT",
  "USER_AUTHORITY",
  "OTHER",
]);
export type CapabilityKind = z.infer<typeof CapabilityKindSchema>;

export const CapabilityAvailabilitySchema = z.enum(["AVAILABLE", "DEGRADED", "UNAVAILABLE"]);
export type CapabilityAvailability = z.infer<typeof CapabilityAvailabilitySchema>;

/**
 * Real, declared facts about one capability — never a live measurement
 * this schema itself performs. `risk` reuses `ActionRiskLevelSchema`
 * (`action-risk.ts`) rather than inventing a second risk vocabulary;
 * `requiresAuthority` mirrors `ActionRisk.requiresAuthority`'s own
 * naming for the same reason. `availability` defaults `AVAILABLE` —
 * a registry entry with no operator-declared availability is assumed
 * usable, not assumed broken.
 */
export const CapabilityMetadataSchema = z
  .object({
    quality: z.number().min(0).max(1).optional(),
    risk: ActionRiskLevelSchema.optional(),
    latencyMsEstimate: z.number().nonnegative().optional(),
    costEstimate: z.number().nonnegative().optional(),
    privacySensitive: z.boolean().optional(),
    contextLimit: z.number().int().positive().optional(),
    verificationSupported: z.boolean().optional(),
    availability: CapabilityAvailabilitySchema.default("AVAILABLE"),
    requiresAuthority: z.boolean().optional(),
  })
  .strict();
export type CapabilityMetadata = z.infer<typeof CapabilityMetadataSchema>;

/**
 * One real, registered execution capacity — human or machine. Distinct
 * from `Skill` (procedural intelligence: "how to do X") and `Resource`
 * (a topology entry: "a person/system/tool that exists"): a
 * `CapabilityRegistryEntry` is the third axis root AGENTS.md's own
 * phrase already named — "Skills, resources, capabilities, systems,
 * human contribution and machine contribution" — real quality/risk/
 * latency/cost/privacy/availability facts about *a kind of execution
 * capacity*, not a procedure or a topology node.
 */
export const CapabilityRegistryEntrySchema = z
  .object({
    id: IdSchema,
    kind: CapabilityKindSchema,
    name: z.string().min(1),
    description: z.string().min(1),
    /** Opaque, provider-independent identifier for whoever actually implements this (e.g. "ntu-repository-edit", "human-review") — never a vendor name in core vocabulary. NTU/B choose the concrete implementation only inside a TaskCapsule's already-permitted constraints; this field never itself grants authority to use it. */
    providerRef: z.string().min(1).optional(),
    metadata: CapabilityMetadataSchema,
  })
  .strict();
export type CapabilityRegistryEntry = z.infer<typeof CapabilityRegistryEntrySchema>;
