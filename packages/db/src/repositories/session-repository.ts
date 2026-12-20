import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "../client.js";
import { sessions } from "../schema/index.js";
import { NotFoundError } from "../errors.js";
import type { CreateSessionInput, SessionRepository } from "./types.js";

export function createSessionRepository(db: Db): SessionRepository {
  return {
    async create(input: CreateSessionInput) {
      const inserted = await db
        .insert(sessions)
        .values({ userId: input.userId, tokenHash: input.tokenHash, expiresAt: input.expiresAt })
        .returning();
      return inserted[0]!;
    },

    async getByTokenHash(tokenHash: string) {
      const rows = await db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).limit(1);
      return rows[0] ?? null;
    },

    async touchLastUsed(id: string, lastUsedAt: Date = new Date()) {
      const updated = await db.update(sessions).set({ lastUsedAt }).where(eq(sessions.id, id)).returning();
      if (!updated[0]) throw new NotFoundError("Session", id);
      return updated[0];
    },

    async revoke(id: string, revokedAt: Date = new Date()) {
      const updated = await db.update(sessions).set({ revokedAt }).where(eq(sessions.id, id)).returning();
      if (!updated[0]) throw new NotFoundError("Session", id);
      return updated[0];
    },

    async revokeAllForUser(userId: string, revokedAt: Date = new Date()) {
      const updated = await db
        .update(sessions)
        .set({ revokedAt })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        .returning({ id: sessions.id });
      return updated.length;
    },
  };
}
