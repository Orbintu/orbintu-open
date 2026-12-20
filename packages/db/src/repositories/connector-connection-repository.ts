import { eq } from "drizzle-orm";
import type { Db } from "../client.js";
import { connectorConnections } from "../schema/index.js";
import { NotFoundError } from "../errors.js";
import type { ConnectorConnectionRepository, CreateConnectorConnectionInput, ListOptions, UpdateConnectorConnectionStatusInput } from "./types.js";

export function createConnectorConnectionRepository(db: Db): ConnectorConnectionRepository {
  return {
    async create(input: CreateConnectorConnectionInput) {
      const inserted = await db
        .insert(connectorConnections)
        .values({
          workspaceId: input.workspaceId,
          type: input.type,
          scopes: input.scopes ?? [],
          status: input.status ?? "CONNECTED",
        })
        .returning();
      return inserted[0]!;
    },

    async getById(id) {
      const rows = await db.select().from(connectorConnections).where(eq(connectorConnections.id, id)).limit(1);
      return rows[0] ?? null;
    },

    async listByWorkspace(workspaceId: string, options?: ListOptions) {
      let query = db.select().from(connectorConnections).where(eq(connectorConnections.workspaceId, workspaceId)).$dynamic();
      if (options?.limit !== undefined) query = query.limit(options.limit);
      if (options?.offset !== undefined) query = query.offset(options.offset);
      return query;
    },

    async updateStatus(id: string, patch: UpdateConnectorConnectionStatusInput) {
      const updated = await db
        .update(connectorConnections)
        .set({
          status: patch.status,
          revokedAt: patch.revokedAt === undefined ? undefined : patch.revokedAt,
          lastSyncedAt: patch.lastSyncedAt === undefined ? undefined : patch.lastSyncedAt,
          statusReason: patch.statusReason === undefined ? undefined : patch.statusReason,
        })
        .where(eq(connectorConnections.id, id))
        .returning();

      if (!updated[0]) throw new NotFoundError("ConnectorConnection", id);
      return updated[0];
    },
  };
}
