import type { ResourceProjection } from "@orbintu/experience-contracts";
import type { FileRow, ResourceRow } from "@orbintu/db";

/**
 * Adapts a real, already-tenant-scoped `ResourceRow` (`@orbintu/db`).
 * Deliberately excludes `description`/`ownerRef`/`permission` — the
 * platform's Class C "local-only user resources" data-residency model
 * (identity/metadata/availability only, never raw local detail).
 */
export function buildResourceProjectionFromResource(row: ResourceRow): ResourceProjection {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    availability: row.availability,
    sensitivity: row.sensitive ? "SENSITIVE" : "STANDARD",
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Adapts a real, already-tenant-scoped `FileRow` (`@orbintu/db`) — `location` is deliberately never included (same Class C discipline). */
export function buildResourceProjectionFromFile(row: FileRow): ResourceProjection {
  return {
    id: row.id,
    name: row.name,
    kind: "FILE",
    availability: row.availability,
    sensitivity: row.sensitivity,
    updatedAt: row.updatedAt.toISOString(),
  };
}
