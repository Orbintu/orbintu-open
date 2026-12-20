import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../client.js";
import { requirements } from "../schema/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../errors.js";
import type { CreateRequirementInput, ListOptions, RequirementRepository, UpdateRequirementInput } from "./types.js";

export function createRequirementRepository(db: Db): RequirementRepository {
  return {
    async create(input) {
      const inserted = await db
        .insert(requirements)
        .values({
          needId: input.needId,
          description: input.description,
          status: input.status,
          criticality: input.criticality ?? "NORMAL",
          dependsOn: input.dependsOn ?? [],
        })
        .returning();
      return inserted[0]!;
    },

    async getById(id) {
      const rows = await db.select().from(requirements).where(eq(requirements.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByNeed(needId, options) {
      let query = db.select().from(requirements).where(eq(requirements.needId, needId)).$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async updateWithVersion(id, expectedVersion, patch: UpdateRequirementInput) {
      const updated = await db
        .update(requirements)
        .set({
          ...patch,
          stateVersion: sql`${requirements.stateVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(requirements.id, id), eq(requirements.stateVersion, expectedVersion)))
        .returning();

      if (updated[0]) return updated[0];

      const current = await db.select().from(requirements).where(eq(requirements.id, id)).limit(1);
      if (!current[0]) throw new NotFoundError("Requirement", id);
      throw new ConcurrencyConflictError("Requirement", id, expectedVersion, current[0].stateVersion);
    },
  };
}
