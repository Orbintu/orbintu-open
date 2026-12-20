import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../client.js";
import { hypotheses } from "../schema/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../errors.js";
import type { CreateHypothesisInput, HypothesisRepository, ListOptions, UpdateHypothesisInput } from "./types.js";

/** DEEPEN-01 — mirrors `requirement-repository.ts`'s exact shape and discipline. */
export function createHypothesisRepository(db: Db): HypothesisRepository {
  return {
    async create(input: CreateHypothesisInput) {
      const inserted = await db
        .insert(hypotheses)
        .values({
          needId: input.needId,
          statement: input.statement,
          confidence: input.confidence,
          provenance: input.provenance,
          materiality: input.materiality ?? "NORMAL",
          evidenceRefs: input.evidenceRefs ?? [],
          supersedesId: input.supersedesId ?? null,
        })
        .returning();
      return inserted[0]!;
    },

    async getById(id) {
      const rows = await db.select().from(hypotheses).where(eq(hypotheses.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByNeed(needId, options?: ListOptions) {
      let query = db.select().from(hypotheses).where(eq(hypotheses.needId, needId)).$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async updateWithVersion(id, expectedVersion, patch: UpdateHypothesisInput) {
      const updated = await db
        .update(hypotheses)
        .set({
          ...patch,
          stateVersion: sql`${hypotheses.stateVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(hypotheses.id, id), eq(hypotheses.stateVersion, expectedVersion)))
        .returning();

      if (updated[0]) return updated[0];

      const current = await db.select().from(hypotheses).where(eq(hypotheses.id, id)).limit(1);
      if (!current[0]) throw new NotFoundError("Hypothesis", id);
      throw new ConcurrencyConflictError("Hypothesis", id, expectedVersion, current[0].stateVersion);
    },
  };
}
