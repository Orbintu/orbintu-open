import { and, eq } from "drizzle-orm";
import type { Db } from "../client.js";
import { events } from "../schema/index.js";
import { NotFoundError } from "../errors.js";
import type { CreateEventInput, EventRepository, ListOptions } from "./types.js";

export function createEventRepository(db: Db): EventRepository {
  return {
    async createIdempotent(input) {
      const inserted = await db
        .insert(events)
        .values({
          workspaceId: input.workspaceId,
          userId: input.userId ?? null,
          type: input.type,
          source: input.source,
          description: input.description ?? null,
          relatedNeedId: input.relatedNeedId ?? null,
          relatedRequirementId: input.relatedRequirementId ?? null,
          payload: input.payload ?? null,
          provenanceSource: input.provenance.source,
          provenanceSourceRef: input.provenance.sourceRef ?? null,
          provenanceCapturedAt: new Date(input.provenance.capturedAt),
          provenanceActorId: input.provenance.actorId ?? null,
          idempotencyKey: input.idempotencyKey,
          occurredAt: new Date(input.occurredAt),
        })
        .onConflictDoNothing({
          target: [events.workspaceId, events.idempotencyKey],
        })
        .returning();

      if (inserted[0]) {
        return { event: inserted[0], created: true };
      }

      const existing = await db
        .select()
        .from(events)
        .where(and(eq(events.workspaceId, input.workspaceId), eq(events.idempotencyKey, input.idempotencyKey)))
        .limit(1);

      if (!existing[0]) {
        throw new Error(
          `Event insert reported a conflict for idempotencyKey ${input.idempotencyKey} but no existing row was found`,
        );
      }

      return { event: existing[0], created: false };
    },

    async getById(id) {
      const rows = await db.select().from(events).where(eq(events.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByWorkspace(workspaceId, options) {
      let query = db
        .select()
        .from(events)
        .where(eq(events.workspaceId, workspaceId))
        .orderBy(events.createdAt)
        .$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async markProcessed(id, processedAt = new Date()) {
      const updated = await db
        .update(events)
        .set({ processedAt })
        .where(eq(events.id, id))
        .returning();
      if (!updated[0]) throw new NotFoundError("Event", id);
      return updated[0];
    },
  };
}
