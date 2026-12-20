import { z } from "zod";
import { CapabilityKindSchema, IdSchema, TimestampsSchema } from "@orbintu/domain";

/**
 * PLATFORM-08 prep — the real, governed external Skill record. Before
 * a real, external (e.g. eventually NVIDIA-catalog-sourced) Skill can
 * ever participate in B/Work formation, it passes through this real,
 * explicit pipeline: propose -> security review -> quality tests ->
 * approve. "Do NOT install/load the entire external catalog into
 * every Need" is structural here, not a policy note: `canParticipate`
 * below is the one real gate, and nothing in `@orbintu/orbi-core`'s
 * `b/` module (or anywhere else) has a path to a Skill that hasn't
 * passed it — see `@orbintu/db`'s own AGENTS.md for how `listApproved`
 * is the only real read path a caller has.
 *
 * Deliberately separate from `SkillDeclarationSchema` (this package's
 * existing, workspace-scoped, already-trusted catalog entry): an
 * `ExternalSkillRecord` is a *candidate* under review, not yet a real
 * Skill. `promoteToSkill` (see `governance.ts`) is the one real,
 * explicit act that turns an `APPROVED` record into a real
 * `SkillDeclaration` persisted the normal way — reusing the existing
 * Skill Registry rather than building a second, parallel one.
 */
export const ExternalSkillApprovalStateSchema = z.enum(["PROPOSED", "UNDER_REVIEW", "APPROVED", "REJECTED", "REVOKED"]);
export type ExternalSkillApprovalState = z.infer<typeof ExternalSkillApprovalStateSchema>;

export const ExternalSkillQualityStateSchema = z.enum(["UNTESTED", "SCENARIO_TESTED", "FAILURE_TESTED", "VERIFIED"]);
export type ExternalSkillQualityState = z.infer<typeof ExternalSkillQualityStateSchema>;

export const ExternalSkillSecurityStateSchema = z.enum(["UNREVIEWED", "REVIEWED_PASS", "REVIEWED_FAIL"]);
export type ExternalSkillSecurityState = z.infer<typeof ExternalSkillSecurityStateSchema>;

export const ExternalSkillRecordSchema = z
  .object({
    id: IdSchema,
    workspaceId: IdSchema,
    /** Which external catalog this came from — e.g. "NVIDIA_NIM". Plain text: no provider registry exists to validate against yet, same "provider-identifying metadata, not a closed core vocabulary" tradeoff `File.ownerRef` already accepts. */
    externalProvider: z.string().min(1),
    externalId: z.string().min(1),
    version: z.string().min(1),
    source: z.string().min(1),
    license: z.string().optional(),
    /** A real content hash of whatever was actually fetched — the real, checkable "this is genuinely what we reviewed" fact a later re-fetch is compared against. */
    contentHash: z.string().min(1),
    normalizedPurpose: z.string().min(1),
    applicableWhen: z.array(z.string()),
    prerequisites: z.array(z.string()),
    informationRequirements: z.array(z.string()),
    reasoningGuidance: z.string().optional(),
    failureModes: z.array(z.string()),
    capabilityRequirements: z.array(CapabilityKindSchema),
    operationPatterns: z.array(z.string()),
    verificationContract: z.string().optional(),
    escalationConditions: z.array(z.string()),
    qualityState: ExternalSkillQualityStateSchema,
    securityState: ExternalSkillSecurityStateSchema,
    approvalState: ExternalSkillApprovalStateSchema,
    /** Set only once `promoteToSkill` has actually run — the real `skills` row id this record became. */
    promotedSkillId: IdSchema.optional(),
    ...TimestampsSchema.shape,
  })
  .strict();
export type ExternalSkillRecord = z.infer<typeof ExternalSkillRecordSchema>;
