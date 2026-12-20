import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { needs } from "./needs.js";
import { requirements } from "./requirements.js";
import { taskCapsules } from "./task-capsules.js";
import { decisionQueueEntries } from "./decision-queue.js";
import { actionClassEnum, actionRiskLevelEnum, workOwnerEnum } from "./enums.js";
import type { AuthorityScope } from "@orbintu/domain";

/**
 * The structured ask behind a DecisionQueueEntry's REQUIRE_APPROVAL/
 * ASK_USER termination — never a bare string. `scope` is JSONB but not an
 * escape hatch: it stores only @orbintu/domain's AuthorityScope shape
 * (closed field set, validated by that package's Zod schema before it
 * reaches this table), same discipline as task_capsules.user_context.
 * `needId`/`requirementId`/`taskCapsuleId` are denormalized out of
 * `scope` for indexed querying — they must always agree with the JSONB
 * payload (enforced at the orbi-core boundary that constructs both, not
 * by a database constraint).
 */
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    decisionQueueEntryId: uuid("decision_queue_entry_id")
      .notNull()
      .references(() => decisionQueueEntries.id, { onDelete: "cascade" }),
    requestedBy: workOwnerEnum("requested_by").notNull(),
    needId: uuid("need_id")
      .notNull()
      .references(() => needs.id, { onDelete: "cascade" }),
    requirementId: uuid("requirement_id").references(() => requirements.id, { onDelete: "cascade" }),
    taskCapsuleId: uuid("task_capsule_id").references(() => taskCapsules.id, { onDelete: "cascade" }),
    actionClass: actionClassEnum("action_class").notNull(),
    scope: jsonb("scope").$type<AuthorityScope>().notNull(),
    reason: text("reason").notNull(),
    whatWillHappen: text("what_will_happen").notNull(),
    riskLevel: actionRiskLevelEnum("risk_level"),
    stateObjectId: uuid("state_object_id").notNull(),
    stateObjectType: text("state_object_type").notNull(),
    stateVersionSnapshot: integer("state_version_snapshot").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("approval_requests_decision_queue_entry_id_idx").on(table.decisionQueueEntryId),
    index("approval_requests_need_id_idx").on(table.needId),
    index("approval_requests_task_capsule_id_idx").on(table.taskCapsuleId),
  ],
);
export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;
export type NewApprovalRequestRow = typeof approvalRequests.$inferInsert;
