import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { needs } from "./needs.js";
import { requirements } from "./requirements.js";
import { taskCapsules } from "./task-capsules.js";
import { decisionResponses } from "./decision-responses.js";
import { users } from "./users.js";
import { actionClassEnum, executionGrantStatusEnum } from "./enums.js";
import type { AuthorityScope } from "@orbintu/domain";

/**
 * The real, structured authorization a write-capable NTU execution must
 * hold before it may act. `decisionResponseId` is NOT NULL and
 * references a real, already-persisted DecisionResponse — there is no
 * column or code path here that lets a grant exist without a human
 * decision behind it. `stateVersionSnapshot` is the exact state version
 * of the object named by `stateObjectId`/`stateObjectType` at issuance —
 * a consuming check compares this against that object's *current*
 * version and fails closed on any mismatch ("Task Capsule mutation
 * invalidates stale grants").
 */
export const executionGrants = pgTable(
  "execution_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerRef: uuid("owner_ref")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    decisionResponseId: uuid("decision_response_id")
      .notNull()
      .references(() => decisionResponses.id, { onDelete: "restrict" }),
    needId: uuid("need_id")
      .notNull()
      .references(() => needs.id, { onDelete: "cascade" }),
    requirementId: uuid("requirement_id").references(() => requirements.id, { onDelete: "cascade" }),
    taskCapsuleId: uuid("task_capsule_id").references(() => taskCapsules.id, { onDelete: "cascade" }),
    actionClass: actionClassEnum("action_class").notNull(),
    scope: jsonb("scope").$type<AuthorityScope>().notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    stateObjectId: uuid("state_object_id").notNull(),
    stateObjectType: text("state_object_type").notNull(),
    stateVersionSnapshot: integer("state_version_snapshot").notNull(),
    policyLineage: jsonb("policy_lineage").$type<string[]>().notNull().default([]),
    reusable: boolean("reusable").notNull().default(false),
    maxUses: integer("max_uses"),
    usesConsumed: integer("uses_consumed").notNull().default(0),
    status: executionGrantStatusEnum("status").notNull().default("ACTIVE"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    stateVersion: integer("state_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("execution_grants_need_id_idx").on(table.needId),
    index("execution_grants_task_capsule_id_idx").on(table.taskCapsuleId),
    index("execution_grants_status_idx").on(table.status),
    index("execution_grants_owner_ref_idx").on(table.ownerRef),
    index("execution_grants_decision_response_id_idx").on(table.decisionResponseId),
  ],
);
export type ExecutionGrantRow = typeof executionGrants.$inferSelect;
export type NewExecutionGrantRow = typeof executionGrants.$inferInsert;
