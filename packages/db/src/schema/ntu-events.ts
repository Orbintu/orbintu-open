import { jsonb, pgTable, index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { ntuRuns } from "./ntu-runs.js";
import { taskCapsules } from "./task-capsules.js";
import { ntuEventTypeEnum } from "./enums.js";

/**
 * Append-only, like `events` — a step of NTU execution is a fact about
 * what happened and is never edited after the fact. `taskCapsuleId` is
 * denormalized alongside `ntuRunId` so lineage back to the TaskCapsule
 * survives even a query that only has the run gone stale/aggregated.
 */
export const ntuEvents = pgTable(
  "ntu_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ntuRunId: uuid("ntu_run_id")
      .notNull()
      .references(() => ntuRuns.id, { onDelete: "cascade" }),
    taskCapsuleId: uuid("task_capsule_id")
      .notNull()
      .references(() => taskCapsules.id, { onDelete: "cascade" }),
    type: ntuEventTypeEnum("type").notNull(),
    description: text("description"),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("ntu_events_ntu_run_id_idx").on(table.ntuRunId),
    index("ntu_events_task_capsule_id_idx").on(table.taskCapsuleId),
    index("ntu_events_occurred_at_idx").on(table.occurredAt),
  ],
);

export type NTUEventRow = typeof ntuEvents.$inferSelect;
export type NewNTUEventRow = typeof ntuEvents.$inferInsert;
