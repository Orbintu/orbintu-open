import { z } from "zod";

/**
 * Minimum Sufficient Intelligence's output vocabulary. A ReadinessVerdict
 * is a yes/no plus the reasons — never a bare boolean, so a caller (or a
 * human reviewing a log) can see *why*, not just *what*. Same
 * `.strict()` discipline as R/B/I's vocabulary.
 */
export const ReadinessVerdictSchema = z
  .object({
    ready: z.boolean(),
    rationale: z.array(z.string()).default([]),
  })
  .strict();
export type ReadinessVerdict = z.infer<typeof ReadinessVerdictSchema>;

/**
 * One verdict per action MSI has a concrete, named invariant to evaluate
 * against — deliberately not one per O_CONTROL_ACTION. MSI does not
 * judge RUN_R/RUN_B/RUN_I/ASK_USER/WAIT readiness; those don't have a
 * "sufficiency" condition to check, only FORM_WORK/VERIFY/COMPLETE do
 * (see o-control/gates.ts's checkReadinessGate, which this assessment is
 * designed to feed).
 */
export const ReadinessAssessmentSchema = z
  .object({
    kind: z.literal("READINESS_ASSESSMENT"),
    canFormWork: ReadinessVerdictSchema,
    canVerify: ReadinessVerdictSchema,
    canComplete: ReadinessVerdictSchema,
    /** INT-15 (MSI Quality): invariant 23, "low confidence + high consequence means do not assume," brought into MSI itself rather than left as a separate, duplicated check elsewhere. `.ready === true` means confirmation IS required — named to match `packages/orbi-core/src/scheduler/gaps.ts`'s own `highStakesConfirmationRequired`. Optional so a pre-INT-15 caller that never supplies `ReadinessInputs.requirementCriticality` sees this default to not-required, never a behavior change to canVerify/canComplete themselves. */
    requiresHumanConfirmation: ReadinessVerdictSchema.optional(),
  })
  .strict();
export type ReadinessAssessment = z.infer<typeof ReadinessAssessmentSchema>;
