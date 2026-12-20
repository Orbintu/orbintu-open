import { integer, pgTable, index, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";
import { resources } from "./resources.js";
import { projects } from "./projects.js";
import { fileSensitivityEnum, capabilityAvailabilityEnum, provenanceSourceEnum } from "./enums.js";

/**
 * POR-11 — the real, first-class File entity. World State only: this
 * table never stores file content, and nothing here has any path to
 * an Evidence row — see @orbintu/domain's file.ts for the full
 * "Files/resources do not automatically become Evidence" discipline
 * this schema exists to make structurally true, not just documented.
 */
export const files = pgTable(
  "files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    location: text("location").notNull(),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "set null" }),
    ownerRef: text("owner_ref"),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    // No Field table exists yet — a plain, unvalidated reference, same
    // tradeoff learning_candidates.scope_ref/wait_conditions.dependency_ref
    // already accept elsewhere in this schema.
    fieldRef: text("field_ref"),
    sensitivity: fileSensitivityEnum("sensitivity").notNull().default("STANDARD"),
    availability: capabilityAvailabilityEnum("availability").notNull().default("AVAILABLE"),
    provenanceSource: provenanceSourceEnum("provenance_source"),
    permission: text("permission"),
    freshness: timestamp("freshness", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("files_workspace_id_idx").on(table.workspaceId),
    index("files_project_id_idx").on(table.projectId),
    index("files_resource_id_idx").on(table.resourceId),
  ],
);

export type FileRow = typeof files.$inferSelect;
export type NewFileRow = typeof files.$inferInsert;
