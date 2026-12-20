import { pgTable, index, boolean, integer, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { needs } from "./needs.js";
import { requirements } from "./requirements.js";
import { decisionQueueStatusEnum, decisionUrgencyEnum } from "./enums.js";

export const decisionQueueEntries = pgTable(
  "decision_queue_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    needId: uuid("need_id")
      .notNull()
      .references(() => needs.id, { onDelete: "cascade" }),
    requirementId: uuid("requirement_id").references(() => requirements.id, { onDelete: "cascade" }),
    summary: text("summary").notNull(),
    urgency: decisionUrgencyEnum("urgency").notNull(),
    requiresDecision: boolean("requires_decision").notNull(),
    canBeBatched: boolean("can_be_batched").notNull(),
    status: decisionQueueStatusEnum("status").notNull().default("PENDING"),
    surfacedAt: timestamp("surfaced_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    stateVersion: integer("state_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("decision_queue_entries_need_id_idx").on(table.needId),
    index("decision_queue_entries_status_idx").on(table.status),
    index("decision_queue_entries_urgency_idx").on(table.urgency),
  ],
);
export type DecisionQueueEntryRow = typeof decisionQueueEntries.$inferSelect;
export type NewDecisionQueueEntryRow = typeof decisionQueueEntries.$inferInsert;
