import { z } from "zod";
import { IdSchema, ScopeSchema, TimestampsSchema } from "./common.js";

/**
 * A high-level outcome the user is oriented toward. Goals are aspirational
 * and long-lived; Needs are the concrete things that must happen to serve them.
 */
export const GoalSchema = z.object({
  id: IdSchema,
  scopeRef: ScopeSchema,
  parentGoalRef: IdSchema.optional(),
  title: z.string(),
  description: z.string().optional(),
  ...TimestampsSchema.shape,
});
export type Goal = z.infer<typeof GoalSchema>;
