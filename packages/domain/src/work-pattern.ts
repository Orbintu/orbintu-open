import { z } from "zod";
import { IdSchema } from "./common.js";
import { LearningScopeSchema } from "./learning-candidate.js";

/**
 * A bounded V0 WorkPattern: an acceleration hint describing how a kind
 * of work has usually gone, never an executable authority grant. It is
 * carried as structured payload inside a LearningCandidate (targetType
 * WORK_PATTERN) rather than persisted as its own entity with its own
 * lifecycle — deliberately, to keep this milestone's scope to the
 * learning foundation itself, not a second state machine.
 *
 * Reuse always requires validating current reality first (see
 * @orbintu/orbi-core's validateWorkPatternApplicability) — a WorkPattern
 * describes what usually happens, never what is currently true.
 */
export const WorkPatternSchema = z
  .object({
    trigger: z.string().min(1),
    usualRequirements: z.array(z.string()).default([]),
    usualResources: z.array(z.string()).default([]),
    typicalWorkSequence: z.array(z.string()).default([]),
    humanRole: z.string().optional(),
    machineRole: z.string().optional(),
    approvalPoints: z.array(z.string()).default([]),
    verificationPattern: z.string().optional(),
    evidenceRefs: z.array(IdSchema).default([]),
    confidence: z.number().min(0).max(1),
    scope: LearningScopeSchema,
  })
  .strict();
export type WorkPattern = z.infer<typeof WorkPatternSchema>;
