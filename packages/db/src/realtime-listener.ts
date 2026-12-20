import postgres from "postgres";

export type NeedChangeHandler = (workspaceId: string, needId: string) => void;

export interface NeedChangeListener {
  /** Registers a handler; returns an unsubscribe function. */
  onNeedChanged(handler: NeedChangeHandler): () => void;
  /** Confirms the underlying LISTEN is actually established (useful in tests to avoid a notify-before-listen race). */
  ready(): Promise<void>;
  close(): Promise<void>;
}

/**
 * One dedicated LISTEN connection, fed by the `needs_notify_change` trigger
 * (`packages/db/drizzle/0035_need_change_notify.sql`). This is a LATENCY
 * OPTIMIZATION ONLY, never the source of truth: canonical state is, and
 * remains, whatever is actually committed in Postgres. A notify only wakes
 * a handler up to re-derive state from a real projection (`buildNeedView`
 * etc.) sooner than the next poll tick would have; it never carries state
 * itself, and losing every notify forever would degrade latency back to
 * the poll interval, never correctness. See `apps/api/src/routes/
 * experience.ts`'s realtime route, which keeps its poll as a genuine
 * fallback, not a vestigial default.
 *
 * The payload is `workspaceId:needId` only — two identifiers, nothing else
 * — callers must treat it as a cue, never as data in its own right. This
 * is asserted, not just documented: `packages/db/tests/realtime-listener.test.ts`
 * captures the raw NOTIFY payload Postgres actually sends and checks it's
 * exactly two UUIDs joined by `:`, with no path for Need/Requirement/
 * Evidence/model content to ever reach it structurally.
 *
 * Reconnection: `postgres.js`'s own `sql.listen()` (which this wraps)
 * already re-subscribes every active channel automatically on connection
 * loss (its internal `onclose` handler replays every registered listener's
 * `LISTEN`) — this file adds no reconnect logic of its own because there is
 * none to add. That reconnect only restores the optimization; it is not
 * relied on for correctness, per the paragraph above.
 *
 * PRODUCTION CONNECTION TOPOLOGY — READ BEFORE DEPLOYING: LISTEN requires a
 * persistent, session-scoped Postgres connection. It silently breaks behind
 * a transaction-mode connection pooler (PgBouncer, Supabase's "Transaction
 * pooler" on port 6543, etc.), which can hand different statements on the
 * same client connection to different backend sessions — a LISTEN issued on
 * one backend becomes invisible to the pooler client afterward, with no
 * error. As of this writing, no Postgres hosting provider has been chosen
 * for this project (dev/CI both use a plain direct Postgres 16 on port
 * 5432 — see `.env.example`, `infra/docker-compose.yml`) and a single
 * `DATABASE_URL` is used everywhere (api, worker, migrations, this
 * listener). If a transaction-pooled `DATABASE_URL` is ever adopted in
 * production, this listener MUST be pointed at a separate direct/session
 * connection string instead (e.g. Supabase's port-5432 "Session pooler" or
 * direct connection, not its 6543 transaction pooler) — `createDb`'s
 * `apps/api/src/db.ts` caller reads `REALTIME_LISTEN_DATABASE_URL` for
 * exactly this, falling back to `DATABASE_URL` only when unset. Silently
 * reusing a transaction-pooled URL here would not error; it would just stop
 * delivering notifications, degrading unnoticed back to the poll-only
 * latency this file was written to improve on.
 */
export function createNeedChangeListener(connectionString: string): NeedChangeListener {
  const sql = postgres(connectionString, { max: 1 });
  const handlers = new Set<NeedChangeHandler>();

  const subscription = sql.listen("need_changed", (payload) => {
    const sep = payload.indexOf(":");
    if (sep === -1) return;
    const workspaceId = payload.slice(0, sep);
    const needId = payload.slice(sep + 1);
    for (const handler of handlers) handler(workspaceId, needId);
  });

  return {
    onNeedChanged(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    async ready() {
      await subscription;
    },
    async close() {
      handlers.clear();
      await subscription.catch(() => undefined);
      await sql.end({ timeout: 5 });
    },
  };
}
