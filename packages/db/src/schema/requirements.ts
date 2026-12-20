import { pgTable, index, integer, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { needs } from "./needs.js";
import { requirementStatusEnum, requirementCriticalityEnum } from "./enums.js";

/**
 * `depends_on` (PR36) has no foreign key — Postgres has no native "array
 * of self-referencing FKs" constraint. A dangling/stale id in it is the
 * caller's mistake to avoid, same tradeoff `evidence_links.subject_id`/
 * `wait_conditions.dependency_ref` already accept elsewhere in this
 * schema; `@orbintu/orbi-core`'s `orchestration/` module treats a
 * dependency id that doesn't resolve to a real Requirement in the same
 * Need as simply not blocking (never crashes, never silently blocks
 * forever on a typo).
 */
export const requirements = pgTable(
  "requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    needId: uuid("need_id")
      .notNull()
      .references(() => needs.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    status: requirementStatusEnum("status").notNull(),
    criticality: requirementCriticalityEnum("criticality").notNull().default("NORMAL"),
    dependsOn: uuid("depends_on").array().notNull().default([]),
    stateVersion: integer("state_version").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("requirements_need_id_idx").on(table.needId),
    index("requirements_status_idx").on(table.status),
  ],
);

export type RequirementRow = typeof requirements.$inferSelect;
export type NewRequirementRow = typeof requirements.$inferInsert;
