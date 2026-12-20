import { z } from "zod";
import { EvidenceFreshnessSchema, EvidenceVerdictSchema, IsoDateTimeSchema } from "./common.js";

/** A single real Evidence observation plus which Need/Requirement it belongs to. `verdict: "Unknown"` is real and legal — never coerced. */
export const EvidenceProjectionSchema = z
  .object({
    id: z.string().min(1),
    needId: z.string().min(1),
    headline: z.string(),
    verdict: EvidenceVerdictSchema,
    source: z.string(),
    resource: z.string().nullable(),
    observedAt: IsoDateTimeSchema,
    observedAgo: z.string(),
    freshness: EvidenceFreshnessSchema,
    summary: z.string(),
  })
  .strict();
export type EvidenceProjection = z.infer<typeof EvidenceProjectionSchema>;

/** PLATFORM-14 — `GET /v1/evidence` list wrapper: every Evidence observation across the workspace's Needs, newest first. */
export const EvidenceListProjectionSchema = z.object({ items: z.array(EvidenceProjectionSchema) }).strict();
export type EvidenceListProjection = z.infer<typeof EvidenceListProjectionSchema>;
