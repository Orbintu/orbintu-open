import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";

/**
 * PR55 — real, server-side, revocable session lifecycle. Deliberately
 * not a JWT: a real session row can be genuinely revoked (logout,
 * "log out everywhere") by updating one row, not by maintaining a
 * separate blocklist to work around a stateless token's own inability
 * to be un-issued. Only `tokenHash` (SHA-256 of the real, random,
 * caller-held session token) is ever persisted — same "never store the
 * literal secret" discipline password hashing already follows; a
 * leaked row in this table is not immediately a usable session for
 * whoever read it. `expiresAt` is a real, checked fact
 * (`@orbintu/auth`'s `verifySession` refuses an expired or revoked row
 * even if the raw token still matches), not merely advisory.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [index("sessions_user_id_idx").on(table.userId), index("sessions_token_hash_idx").on(table.tokenHash)],
);

export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
