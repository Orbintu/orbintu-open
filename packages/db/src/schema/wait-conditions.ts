import { jsonb, pgTable, index, boolean, integer, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { needs } from "./needs.js";
import { waitConditionKindEnum } from "./enums.js";
import type { RecurrenceRule } from "@orbintu/domain";

export const waitConditions = pgTable(
  "wait_conditions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    needId: uuid("need_id")
      .notNull()
      .references(() => needs.id, { onDelete: "cascade" }),
    kind: waitConditionKindEnum("kind").notNull(),
    description: text("description").notNull(),
    resolved: boolean("resolved").notNull().default(false),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    wakeAt: timestamp("wake_at", { withTimezone: true }),
    dependencyRef: uuid("dependency_ref"),
    matchEventType: text("match_event_type"),
    /** PR39: meaningful only for a TIME-kind condition. Stores only @orbintu/domain's closed RecurrenceRule shape, same discipline as every other JSONB column in this schema. */
    recurrenceRule: jsonb("recurrence_rule").$type<RecurrenceRule>(),
    stateVersion: integer("state_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("wait_conditions_need_id_idx").on(table.needId),
    index("wait_conditions_wake_at_idx").on(table.wakeAt),
    index("wait_conditions_resolved_idx").on(table.resolved),
  ],
);
export type WaitConditionRow = typeof waitConditions.$inferSelect;
export type NewWaitConditionRow = typeof waitConditions.$inferInsert;
