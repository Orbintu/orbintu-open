import { z } from "zod";
import { CapabilityKindSchema, DemandTypeSchema } from "@orbintu/domain";

/**
 * Per root AGENTS.md: "Reusable procedural intelligence." V0 scope was
 * a declarative catalog entry only — name + description. INT-08
 * (Skill Intelligence V1) extends this additively with real,
 * optional structured metadata: what real `DemandType`(s) a Skill
 * actually covers and what real `CapabilityKind`(s) it needs to run —
 * both closed vocabularies already owned by `@orbintu/domain`, never
 * free text. Every existing field/caller keeps working exactly as
 * before: a Skill declaring only `name`/`description` remains valid
 * (`appliesToDemandTypes` etc. stay `undefined`, not defaulted, so a
 * pre-INT-08 declaration round-trips identically).
 *
 * Still no executable procedure, no parameters, no versioning — this
 * is structured *matching* metadata, not an execution contract. "How"
 * a Skill actually gets performed remains Work Compiler/NTU's job
 * once real Work exists; this only lets B's matching (see
 * `matchSkillsToDemand` below) reason about *which* Skill is
 * structurally relevant, deterministically, without a model call.
 */
export const SkillDeclarationSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().min(1),
    /** Real DemandTypes this Skill can help satisfy — never invented per-call; a Skill's own declared coverage. */
    appliesToDemandTypes: z.array(DemandTypeSchema).optional(),
    /** NTU-EXECUTION plane vocabulary: the domain `CapabilityKind`s (the same ones the Capability Registry and `DeviceResource` use) this Skill needs the user's execution environment to provide. Never an ORBI intelligence class (those are modeled only by `SkillContractSchema`'s `ORBI_INTELLIGENCE` requirements). Real CapabilityKinds this Skill needs available to actually run — checked, never assumed, by `matchSkillsToDemand`'s optional availability filter. */
    requiresCapabilityKind: z.array(CapabilityKindSchema).optional(),
    /** Plain-language conditions a caller (a human reviewer, a future planner) should read before assuming this Skill applies — never machine-evaluated here. */
    preconditions: z.array(z.string()).optional(),
  })
  .strict();
export type SkillDeclaration = z.infer<typeof SkillDeclarationSchema>;
