import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../client.js";
import { policyRuleChanges, policyRules } from "../schema/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../errors.js";
import type { CreatePolicyRuleInput, ListOptions, PolicyRuleRepository, UpdatePolicyRuleInput } from "./types.js";
import type { PolicyRule } from "@orbintu/domain";

function toDomainRule(row: typeof policyRules.$inferSelect): PolicyRule {
  return {
    id: row.id,
    sourceLevel: row.sourceLevel,
    category: row.category,
    appliesTo: row.appliesTo,
    effect: row.effect,
    reason: row.reason,
    scopeRef: row.scopeRef ?? undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createPolicyRuleRepository(db: Db): PolicyRuleRepository {
  return {
    async create(input: CreatePolicyRuleInput) {
      if (input.sourceLevel === "EXPLICIT_USER_INSTRUCTION") {
        throw new RangeError(
          "EXPLICIT_USER_INSTRUCTION is the current conversation's own instruction and can never be persisted to the Charter — persisting it would let stored state silently reassert a past instruction as if it were the current one",
        );
      }

      return db.transaction(async (tx) => {
        const inserted = await tx
          .insert(policyRules)
          .values({
            workspaceId: input.workspaceId,
            sourceLevel: input.sourceLevel,
            category: input.category,
            appliesTo: input.appliesTo,
            effect: input.effect,
            reason: input.reason,
            scopeRef: input.scopeRef ?? null,
          })
          .returning();
        const row = inserted[0]!;

        await tx.insert(policyRuleChanges).values({
          policyRuleId: row.id,
          changeType: "CREATED",
          changedBy: input.changedBy,
          afterValue: toDomainRule(row),
          reason: input.changeReason,
          stateVersion: row.stateVersion,
        });

        return row;
      });
    },

    async getById(id) {
      const rows = await db.select().from(policyRules).where(eq(policyRules.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByWorkspace(workspaceId: string, options?: ListOptions & { activeOnly?: boolean }) {
      const conditions = [eq(policyRules.workspaceId, workspaceId)];
      if (options?.activeOnly) conditions.push(eq(policyRules.active, true));
      let query = db
        .select()
        .from(policyRules)
        .where(and(...conditions))
        .$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async updateWithVersion(id: string, expectedVersion: number, patch: UpdatePolicyRuleInput) {
      return db.transaction(async (tx) => {
        const current = await tx.select().from(policyRules).where(eq(policyRules.id, id)).limit(1);
        if (!current[0]) throw new NotFoundError("PolicyRule", id);
        const before = current[0];

        const updated = await tx
          .update(policyRules)
          .set({
            category: patch.category ?? undefined,
            appliesTo: patch.appliesTo ?? undefined,
            effect: patch.effect ?? undefined,
            reason: patch.reason ?? undefined,
            scopeRef: patch.scopeRef === undefined ? undefined : patch.scopeRef,
            stateVersion: sql`${policyRules.stateVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(policyRules.id, id), eq(policyRules.stateVersion, expectedVersion)))
          .returning();

        if (!updated[0]) {
          throw new ConcurrencyConflictError("PolicyRule", id, expectedVersion, before.stateVersion);
        }
        const after = updated[0];

        await tx.insert(policyRuleChanges).values({
          policyRuleId: id,
          changeType: "UPDATED",
          changedBy: patch.changedBy,
          beforeValue: toDomainRule(before),
          afterValue: toDomainRule(after),
          reason: patch.changeReason,
          stateVersion: after.stateVersion,
        });

        return after;
      });
    },

    async setActive(id: string, expectedVersion: number, active: boolean, changedBy: string, changeReason: string) {
      return db.transaction(async (tx) => {
        const current = await tx.select().from(policyRules).where(eq(policyRules.id, id)).limit(1);
        if (!current[0]) throw new NotFoundError("PolicyRule", id);
        const before = current[0];

        const updated = await tx
          .update(policyRules)
          .set({ active, stateVersion: sql`${policyRules.stateVersion} + 1`, updatedAt: new Date() })
          .where(and(eq(policyRules.id, id), eq(policyRules.stateVersion, expectedVersion)))
          .returning();

        if (!updated[0]) {
          throw new ConcurrencyConflictError("PolicyRule", id, expectedVersion, before.stateVersion);
        }
        const after = updated[0];

        await tx.insert(policyRuleChanges).values({
          policyRuleId: id,
          changeType: active ? "REACTIVATED" : "DEACTIVATED",
          changedBy,
          beforeValue: toDomainRule(before),
          afterValue: active ? toDomainRule(after) : undefined,
          reason: changeReason,
          stateVersion: after.stateVersion,
        });

        return after;
      });
    },

    async listChangeHistory(policyRuleId: string, options?: ListOptions) {
      let query = db
        .select()
        .from(policyRuleChanges)
        .where(eq(policyRuleChanges.policyRuleId, policyRuleId))
        .orderBy(asc(policyRuleChanges.changedAt))
        .$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },
  };
}
