import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../client.js";
import { learningCandidates } from "../schema/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../errors.js";
import type {
  CreateLearningCandidateInput,
  LearningCandidateRepository,
  ListOptions,
  UpdateLearningCandidateStatusInput,
} from "./types.js";

export function createLearningCandidateRepository(db: Db): LearningCandidateRepository {
  return {
    async create(input: CreateLearningCandidateInput) {
      const inserted = await db
        .insert(learningCandidates)
        .values({
          workspaceId: input.workspaceId,
          targetType: input.targetType,
          proposedChange: input.proposedChange,
          scopeLevel: input.scopeLevel,
          scopeRef: input.scopeRef ?? null,
          sourceRef: input.sourceRef,
          supportingEvidenceRefs: input.supportingEvidenceRefs ?? [],
          contradictingEvidenceRefs: input.contradictingEvidenceRefs ?? [],
          sourceStrength: input.sourceStrength,
          confidence: input.confidence,
          freshness: new Date(input.freshness),
          expectedFutureUtility: input.expectedFutureUtility,
          status: input.status,
          supersedes: input.supersedes ?? null,
        })
        .returning();
      return inserted[0]!;
    },

    async getById(id) {
      const rows = await db.select().from(learningCandidates).where(eq(learningCandidates.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByWorkspace(workspaceId, options?: ListOptions) {
      let query = db.select().from(learningCandidates).where(eq(learningCandidates.workspaceId, workspaceId)).$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async listByTarget(workspaceId, targetType, scopeLevel, scopeRef, options?: ListOptions) {
      const scopeCondition = scopeRef === null ? isNull(learningCandidates.scopeRef) : eq(learningCandidates.scopeRef, scopeRef);
      let query = db
        .select()
        .from(learningCandidates)
        .where(
          and(
            eq(learningCandidates.workspaceId, workspaceId),
            eq(learningCandidates.targetType, targetType),
            eq(learningCandidates.scopeLevel, scopeLevel),
            scopeCondition,
          ),
        )
        .$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async updateStatus(id, expectedVersion, patch: UpdateLearningCandidateStatusInput) {
      const updated = await db
        .update(learningCandidates)
        .set({
          status: patch.status,
          supersedes: patch.supersedes ?? undefined,
          stateVersion: sql`${learningCandidates.stateVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(learningCandidates.id, id), eq(learningCandidates.stateVersion, expectedVersion)))
        .returning();

      if (updated[0]) return updated[0];

      const current = await db.select().from(learningCandidates).where(eq(learningCandidates.id, id)).limit(1);
      if (!current[0]) throw new NotFoundError("LearningCandidate", id);
      throw new ConcurrencyConflictError("LearningCandidate", id, expectedVersion, current[0].stateVersion);
    },
  };
}
