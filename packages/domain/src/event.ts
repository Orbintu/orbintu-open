import { z } from "zod";
import { IdSchema, ProvenanceSchema, ScopeSchema, TimestampSchema } from "./common.js";

/**
 * Something that happened in reality that ORBI/NTU may need to react to
 * (a change in the world, not a step of task execution — see NTUEvent).
 */
export const EventSchema = z.object({
  id: IdSchema,
  scopeRef: ScopeSchema.optional(),
  type: z.string(),
  description: z.string().optional(),
  occurredAt: TimestampSchema,
  relatedNeedRef: IdSchema.optional(),
  relatedRequirementRef: IdSchema.optional(),
  provenance: ProvenanceSchema,
  payload: z.record(z.unknown()).optional(),
});
export type Event = z.infer<typeof EventSchema>;
