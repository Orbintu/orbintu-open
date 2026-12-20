import { z } from "zod";

/**
 * BACKEND-02 — the CONTINUE/CORRECT/CANCEL command contracts. Both the review read/write shapes and the
 * ProductCorrection request union already existed as real, working code before this file did
 * (`@orbintu/runtime`'s `InterpretationReview`/`reviewInterpretation` in `product/interpretation-review.ts`,
 * `ProductCorrection`/`correct()` in `product/commands.ts`) — this package had simply never grown a typed,
 * versioned contract for them (`@orbintu/experience-contracts`'s own stated purpose). Field-for-field
 * identical to those real types, never re-derived or loosened; keep both sides in sync by hand, the same
 * discipline every other file in this package already follows.
 */

/** Mirrors `@orbintu/runtime`'s `ReviewDecision` exactly — CONTINUE and CANCEL only. CORRECT is a distinct
 * command (`ProductCorrectionSchema` below), not a review decision: a correction supersedes the review
 * rather than answering it. */
export const ReviewDecisionSchema = z.enum(["CONTINUE", "CANCEL"]);
export type ReviewDecisionContract = z.infer<typeof ReviewDecisionSchema>;

export const ReviewCommandRequestSchema = z.object({ decision: ReviewDecisionSchema }).strict();
export type ReviewCommandRequest = z.infer<typeof ReviewCommandRequestSchema>;

/** Mirrors `reviewInterpretation`'s real return shape. `grantsAuthority` is always `false` — CONTINUE never
 * itself unlocks Work, deploy, spend, or any other side-effect authority; those stay separate, explicit
 * ExecutionGrants. Encoding it as a schema-level literal (not just a doc comment) means a caller cannot even
 * type-check code that assumes otherwise. */
export const ReviewCommandResponseSchema = z
  .object({
    recorded: ReviewDecisionSchema,
    grantsAuthority: z.literal(false),
    binding: z.object({ fingerprint: z.string().min(1), interpretationVersion: z.number().int().nonnegative(), needStateVersion: z.number().int().nonnegative() }).strict(),
  })
  .strict();
export type ReviewCommandResponse = z.infer<typeof ReviewCommandResponseSchema>;

/** Mirrors `InterpretationReview`'s real `version` field — the fingerprint/version triple a client must
 * echo back (or at least compare) before trusting that a CONTINUE still applies to the reading it saw. */
export const InterpretationVersionSchema = z
  .object({ interpretation: z.number().int().nonnegative(), needState: z.number().int().nonnegative(), fingerprint: z.string().min(1) })
  .strict();
export type InterpretationVersionContract = z.infer<typeof InterpretationVersionSchema>;

/** Mirrors `@orbintu/runtime`'s real `ProductCorrection` union (`product/commands.ts`) exactly — the same
 * closed vocabulary of what a correction actually changes, never a generic free-text "feedback" blob. Kept
 * as a discriminated union on `kind` so an unknown kind fails validation instead of silently no-op'ing. */
export const ProductCorrectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("NOT_WHAT_I_MEANT"), needId: z.string().min(1), text: z.string().min(1), correctionClass: z.string().optional() }).strict(),
  z.object({ kind: z.literal("INFORMATION_WRONG"), needId: z.string().min(1), text: z.string().min(1), correctionClass: z.string().optional() }).strict(),
  z.object({ kind: z.literal("CHANGE_OUTCOME"), requirementId: z.string().min(1), text: z.string().min(1), correctionClass: z.string().optional() }).strict(),
  z.object({ kind: z.literal("CHANGE_PROJECT"), needId: z.string().min(1), projectId: z.string().min(1).nullable(), correctionClass: z.string().optional() }).strict(),
  z.object({ kind: z.literal("DONT_USE_BELIEF"), candidateId: z.string().min(1) }).strict(),
  z.object({ kind: z.enum(["ONLY_THIS_PROJECT", "USE_MORE_GENERALLY"]), candidateId: z.string().min(1), projectId: z.string().min(1).optional() }).strict(),
  z.object({ kind: z.enum(["I_WANT_TO_DO_THIS_MYSELF", "YOU_CAN_HANDLE_THIS"]), capability: z.string().min(1), projectId: z.string().min(1).optional(), needId: z.string().min(1).optional() }).strict(),
]);
export type ProductCorrectionContract = z.infer<typeof ProductCorrectionSchema>;

/** The real `POST /product/corrections` request body shape — a caller needs this (not the bare union above)
 * so a route doesn't need its own direct `zod` dependency just to nest the union under `{ correction }`. */
export const ProductCorrectionRequestSchema = z.object({ correction: ProductCorrectionSchema }).strict();
export type ProductCorrectionRequest = z.infer<typeof ProductCorrectionRequestSchema>;

/** Mirrors `correct()`'s real return shape — one human-readable confirmation, never the correction payload
 * echoed back (the request already had it) and never internal reducer/event detail. */
export const ProductCorrectionResponseSchema = z.object({ applied: z.string().min(1) }).strict();
export type ProductCorrectionResponse = z.infer<typeof ProductCorrectionResponseSchema>;
