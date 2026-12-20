import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";
import { PolicyRuleSchema } from "./policy-rule.js";

/**
 * What actually happened to a persisted `PolicyRule` — the closed
 * vocabulary a real audit trail is built from. `DEACTIVATED` (never a
 * hard delete) is "reset": the rule stops governing, but its full
 * history survives. `REACTIVATED` is a deliberate un-reset, not implied
 * by anything else.
 */
export const PolicyChangeTypeSchema = z.enum(["CREATED", "UPDATED", "DEACTIVATED", "REACTIVATED"]);
export type PolicyChangeType = z.infer<typeof PolicyChangeTypeSchema>;

/**
 * A real, append-only audit record of one change to the user's Personal
 * Operating Charter — root AGENTS.md invariant 12, "important state
 * changes are versioned and auditable," made concrete for policy state
 * specifically. Every field the roadmap requires is present and
 * non-optional where it must be: who changed it (`changedBy`), when
 * (`changedAt`), the old value (`before`, absent only for `CREATED`), the
 * new value (`after`, absent only for `DEACTIVATED`), scope (carried on
 * `before`/`after`'s own `scopeRef`), reason/source (`reason`), and
 * `stateVersion` (the resulting `PolicyRule.stateVersion` after this
 * change — not modeled on `PolicyRuleSchema` itself, since that domain
 * contract predates persistence and stateVersion is a DB-layer concern
 * like every other entity's optimistic-concurrency counter).
 */
export const PolicyRuleChangeSchema = z
  .object({
    id: IdSchema,
    policyRuleRef: IdSchema,
    changeType: PolicyChangeTypeSchema,
    changedBy: IdSchema,
    changedAt: TimestampSchema,
    before: PolicyRuleSchema.optional(),
    after: PolicyRuleSchema.optional(),
    reason: z.string().min(1),
    stateVersion: z.number().int().nonnegative(),
  })
  .strict()
  .refine((v) => (v.changeType === "CREATED" ? v.before === undefined : v.before !== undefined), {
    message: "before is required for every change type except CREATED",
    path: ["before"],
  })
  .refine((v) => (v.changeType === "DEACTIVATED" ? v.after === undefined : v.after !== undefined), {
    message: "after is required for every change type except DEACTIVATED",
    path: ["after"],
  });
export type PolicyRuleChange = z.infer<typeof PolicyRuleChangeSchema>;
