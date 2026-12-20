import { createDb, createRepositories } from "@orbintu/db";
import { createRealtimeHub } from "./realtime-hub.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL must be set to run apps/api — see .env.example");
}

export const { db, sql } = createDb(databaseUrl);
export const repos = createRepositories(db);
// BACKEND-03: one dedicated LISTEN connection for the whole process, shared
// by every `/v1/realtime` SSE client — see realtime-hub.ts. LISTEN needs a
// persistent, session-scoped connection and silently breaks behind a
// transaction-mode pooler (PgBouncer / Supabase's port-6543 pooler) — see
// @orbintu/db's realtime-listener.ts for the full explanation. If
// production ever puts a transaction pooler in front of DATABASE_URL,
// REALTIME_LISTEN_DATABASE_URL must be set to a direct/session connection
// string instead; today (no Postgres hosting provider chosen yet, see
// PRIVATE_ALPHA_RELEASE_CANDIDATE.md) both are the same plain connection.
export const realtimeHub = createRealtimeHub(process.env.REALTIME_LISTEN_DATABASE_URL ?? databaseUrl);
