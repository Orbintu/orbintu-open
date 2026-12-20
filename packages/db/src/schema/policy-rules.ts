import { boolean, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { policyCategoryEnum, policyEffectEnum, policySourceLevelEnum } from "./enums.js";

/**
 * Persists @orbintu/domain's `PolicyRule` — the real, versioned,
 * user-controllable Personal Operating Charter. A rule is never
 * hard-deleted: `active: false` is "reset" (roadmap's own verb) — the
 * rule stops governing (`charter/loadCharterRules` in @orbintu/policies
 * filters to `active: true`), but its row and full change history
 * (`policy_rule_changes`) survive, so "who changed it, when, old value,
 * new value" is never lost.
 *
 * `state_version` backs real optimistic concurrency
 * (`PolicyRuleRepository.updateWithVersion`), same pattern as every
 * other consequential entity in this schema.
 */
export const policyRules = pgTable(
  "policy_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sourceLevel: policySourceLevelEnum("source_level").notNull(),
    category: policyCategoryEnum("category").notNull(),
    appliesTo: text("applies_to").notNull(),
    effect: policyEffectEnum("effect").notNull(),
    reason: text("reason").notNull(),
    scopeRef: uuid("scope_ref"),
    active: boolean("active").notNull().default(true),
    stateVersion: integer("state_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("policy_rules_workspace_id_idx").on(table.workspaceId),
    index("policy_rules_applies_to_idx").on(table.appliesTo),
    index("policy_rules_active_idx").on(table.active),
  ],
);
export type PolicyRuleRow = typeof policyRules.$inferSelect;
export type NewPolicyRuleRow = typeof policyRules.$inferInsert;
