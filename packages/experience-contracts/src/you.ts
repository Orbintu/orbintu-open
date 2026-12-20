import { z } from "zod";

/** Maps 1:1 onto `@orbintu/runtime`'s real `PersonModelItem` (`buildHowOrbiWorks`) — a real learned pattern or a real standing rule, never hidden reasoning. */
export const PersonModelItemSchema = z
  .object({
    id: z.string().min(1),
    area: z.string(),
    statement: z.string(),
    scope: z.string(),
    state: z.string(),
    source: z.string(),
    canCorrect: z.boolean(),
    canForget: z.boolean(),
    kind: z.enum(["LEARNED", "RULE"]),
  })
  .strict();
export type PersonModelItem = z.infer<typeof PersonModelItemSchema>;

/**
 * The "how ORBINTU works with you" surface — every real learned
 * pattern and standing rule, in one plain-language list. Never exposes
 * chain-of-thought: only the real, already-summarized statement each
 * item's own source (`@orbintu/orbi-core`) produced.
 */
export const YouProjectionSchema = z
  .object({
    items: z.array(PersonModelItemSchema),
    authorityNote: z.string(),
    isEmpty: z.boolean(),
    emptyMessage: z.string().nullable(),
  })
  .strict();
export type YouProjection = z.infer<typeof YouProjectionSchema>;
