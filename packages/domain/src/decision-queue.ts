import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

/**
 * How urgently a real candidate for the human's attention needs to be
 * surfaced. `IMMEDIATE` is the only tier that bypasses interruption
 * budgets and quiet periods outright — everything else is subject to
 * "is this interruption worth the cost."
 */
export const DecisionUrgencySchema = z.enum(["LOW", "NORMAL", "HIGH", "IMMEDIATE"]);
export type DecisionUrgency = z.infer<typeof DecisionUrgencySchema>;

/**
 * What actually happened to a real candidate for the human's attention.
 * `SURFACED`/`BATCHED`/`SUPPRESSED` describe how the Attention System
 * (`@orbintu/orbi-core`'s `attention/`) disposed of it; `RESOLVED` is a
 * later, separate, deliberate act (the human actually responded, or the
 * underlying reason went away) — being surfaced never itself resolves
 * anything.
 */
export const DecisionQueueStatusSchema = z.enum(["PENDING", "SURFACED", "BATCHED", "SUPPRESSED", "RESOLVED"]);
export type DecisionQueueStatus = z.infer<typeof DecisionQueueStatusSchema>;

/**
 * A real, persisted candidate for the human's attention — never an
 * ephemeral in-memory notification. Treating human attention as scarce
 * (the roadmap's own framing) requires the queue itself to be durable:
 * an item not surfaced today because a quiet period or an interruption
 * budget was in effect must still be there tomorrow, not silently lost.
 *
 * `requiresDecision: false` marks a real item ORBI genuinely can handle
 * on its own (an FYI, not a decision) — the Attention System routes
 * those toward suppression/batching by default, never toward
 * interrupting the human, "a mature ORBI should become quieter, not
 * noisier."
 */
export const DecisionQueueEntrySchema = z
  .object({
    id: IdSchema,
    needRef: IdSchema,
    requirementRef: IdSchema.optional(),
    summary: z.string().min(1),
    urgency: DecisionUrgencySchema,
    requiresDecision: z.boolean(),
    canBeBatched: z.boolean(),
    status: DecisionQueueStatusSchema,
    createdAt: TimestampSchema,
    surfacedAt: TimestampSchema.optional(),
    resolvedAt: TimestampSchema.optional(),
  })
  .strict();
export type DecisionQueueEntry = z.infer<typeof DecisionQueueEntrySchema>;
