import { z } from "zod";
import { IdSchema, ScopeSchema, StateRefSchema, TimestampsSchema } from "./common.js";

/**
 * A Need is not a Task. It is the standing gap between the user's current
 * reality and a desired one — it exists whether or not any work has been
 * planned to close it, and it survives across however many tasks that takes.
 */
export const NeedStatusSchema = z.enum([
  "POSSIBLE",
  "UNDERSTANDING",
  "WAITING_INFORMATION",
  "WAITING_USER",
  "READY_FOR_WORK",
  "EXECUTING",
  "VERIFYING",
  "BLOCKED",
  "COMPLETED",
  "CANCELLED",
]);
export type NeedStatus = z.infer<typeof NeedStatusSchema>;

export const NeedSchema = z.object({
  id: IdSchema,
  scopeRef: ScopeSchema,
  projectRef: IdSchema.optional(),
  goalRef: IdSchema.optional(),
  title: z.string(),
  description: z.string().optional(),
  status: NeedStatusSchema,
  stateRef: StateRefSchema,
  ...TimestampsSchema.shape,
});
export type Need = z.infer<typeof NeedSchema>;
