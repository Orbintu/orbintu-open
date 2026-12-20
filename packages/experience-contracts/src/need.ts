import { z } from "zod";
import { DecisionChoiceSchema, DecisionKindSchema, EvidenceFreshnessSchema, EvidenceVerdictSchema, IsoDateTimeSchema, ProductStateSchema, RequirementMarkSchema, WorkItemStatusSchema } from "./common.js";

/** Maps 1:1 onto `@orbintu/runtime`'s real `RequirementItem` (`requirementMarkOf` already correctly distinguishes VERIFIED from CHECKING/SATISFIED_UNVERIFIED — never re-derived here). */
export const NeedRequirementProjectionSchema = z
  .object({
    id: z.string().min(1),
    text: z.string(),
    mark: RequirementMarkSchema,
    glyph: z.string(),
    label: z.string(),
    /** What evidence proved this, when `mark` is VERIFIED — never present for any other mark. */
    provedBy: z.string().nullable(),
  })
  .strict();
export type NeedRequirementProjection = z.infer<typeof NeedRequirementProjectionSchema>;

/** Maps 1:1 onto `WorkItem`. */
export const NeedCurrentActivityItemSchema = z
  .object({
    title: z.string(),
    status: WorkItemStatusSchema,
    detail: z.string(),
  })
  .strict();
export type NeedCurrentActivityItem = z.infer<typeof NeedCurrentActivityItemSchema>;

export const NeedWaitingStateSchema = z
  .object({
    what: z.string(),
    wakesWhen: z.string(),
  })
  .strict();
export type NeedWaitingState = z.infer<typeof NeedWaitingStateSchema>;

/** Maps 1:1 onto `DecisionCard`. `exactPermission`/`scope` are already the real, exact grant text — never a summary that could hide what's actually being asked. */
export const NeedDecisionSchema = z
  .object({
    decisionId: z.string().min(1),
    approvalRequestId: z.string().nullable(),
    kind: DecisionKindSchema,
    title: z.string(),
    whatOrbintuNeeds: z.string(),
    whyItMatters: z.string(),
    exactPermission: z.string().nullable(),
    scope: z.object({ allowed: z.array(z.string()), notAllowed: z.array(z.string()), singleUse: z.boolean() }).strict().nullable(),
    options: z.array(z.object({ id: DecisionChoiceSchema, label: z.string(), consequence: z.string() }).strict()),
    recommendation: z.string().nullable(),
    evidenceAvailable: z.number().int().nonnegative(),
  })
  .strict();
export type NeedDecision = z.infer<typeof NeedDecisionSchema>;

/** One real Evidence observation (`EvidenceCard`), never a raw model claim — `verdict: "Unknown"` is a real, legal, un-coerced value. */
export const NeedEvidenceItemSchema = z
  .object({
    id: z.string().min(1),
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

/** A real, counted aggregate over this Need's Evidence — every count derived from the real `verdict` values above, never a separate judgment. */
export const NeedEvidenceSummarySchema = z
  .object({
    items: z.array(NeedEvidenceItemSchema),
    verifiedCount: z.number().int().nonnegative(),
    contradictingCount: z.number().int().nonnegative(),
    unknownCount: z.number().int().nonnegative(),
  })
  .strict();
export type NeedEvidenceSummary = z.infer<typeof NeedEvidenceSummarySchema>;

/** A real, counted aggregate over this Need's current work (`WorkItem[]`) — counts, not a new completion judgment. */
export const NeedWorkSummarySchema = z
  .object({
    items: z.array(NeedCurrentActivityItemSchema),
    workingCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  })
  .strict();
export type NeedWorkSummary = z.infer<typeof NeedWorkSummarySchema>;

/**
 * A real, counted aggregate over this Need's Requirements. `verifiedCount`
 * counts only `mark === "VERIFIED"` — a Requirement whose underlying
 * status is `SATISFIED_UNVERIFIED` (rendered as `CHECKING`) is counted
 * in `checkingCount`, never here. `allVerified` is true only when every
 * real Requirement is actually verified — this field never claims a
 * Need is complete; only `NeedProjection.complete` (sourced from ORBI's
 * own `NeedView.complete`, never re-derived) does that.
 */
export const NeedVerificationSummarySchema = z
  .object({
    requirementsTotal: z.number().int().nonnegative(),
    verifiedCount: z.number().int().nonnegative(),
    checkingCount: z.number().int().nonnegative(),
    blockedCount: z.number().int().nonnegative(),
    notYetCount: z.number().int().nonnegative(),
    allVerified: z.boolean(),
  })
  .strict();
export type NeedVerificationSummary = z.infer<typeof NeedVerificationSummarySchema>;

export const NeedWhyAnswerSchema = z
  .object({
    question: z.string(),
    answer: z.string(),
    basis: z.array(z.object({ kind: z.enum(["PURPOSE", "TRUTH", "POLICY", "PROVENANCE", "STATE"]), note: z.string() }).strict()),
  })
  .strict();

export const NeedWhyProjectionSchema = z
  .object({
    answers: z.array(NeedWhyAnswerSchema),
  })
  .strict();
export type NeedWhyProjection = z.infer<typeof NeedWhyProjectionSchema>;

/**
 * `complete`/`completionBasis` are carried through verbatim from
 * `@orbintu/runtime`'s real `NeedView` — ORBI's own completion
 * decision, never re-derived from `workSummary`/`verification` by this
 * contract or its builder (see `packages/projections`' own "Task
 * completed does not render Need completed" test).
 */
export const NeedOutcomeSchema = z
  .object({
    complete: z.boolean(),
    completionBasis: z.string().nullable(),
  })
  .strict();
export type NeedOutcome = z.infer<typeof NeedOutcomeSchema>;

/**
 * The full Need detail view. Every field here is either carried
 * through verbatim from `@orbintu/runtime`'s real `NeedView`
 * (`buildNeedView`) or a real, deterministic count over its own
 * already-real arrays — nothing in this contract or its builder
 * re-derives ORBI's own Need/Requirement/completion semantics.
 * `desiredReality` is the one field `NeedView` itself doesn't carry
 * (a real gap — see this package's own AGENTS.md); its builder takes
 * it separately from the raw `NeedRow` already available wherever
 * `buildNeedView` is called.
 */
export const NeedProjectionSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    projectId: z.string().nullable(),
    projectTitle: z.string().nullable(),
    status: ProductStateSchema,
    statusLabel: z.string(),
    line: z.string(),
    desiredReality: z.string().nullable(),
    currentReality: z.string(),
    requirements: z.array(NeedRequirementProjectionSchema),
    currentActivity: z.array(NeedCurrentActivityItemSchema),
    waiting: z.array(NeedWaitingStateSchema),
    /** A short, real summary of what the person owes right now — the first real Decision's own `whatOrbintuNeeds`, never fabricated copy. `null` when nothing is waiting on them. */
    needsYou: z.string().nullable(),
    decisions: z.array(NeedDecisionSchema),
    evidenceSummary: NeedEvidenceSummarySchema,
    workSummary: NeedWorkSummarySchema,
    verification: NeedVerificationSummarySchema,
    outcome: NeedOutcomeSchema,
    controls: z.object({ canPause: z.boolean(), canResume: z.boolean(), canStop: z.boolean(), note: z.string().nullable() }).strict(),
    /** PLATFORM-14C — the durable Signal this Need was formed from; null when it was not formed from a Signal. */
    sourceSignalId: z.string().min(1).nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type NeedProjection = z.infer<typeof NeedProjectionSchema>;
