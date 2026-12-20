import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema/index.js";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * Creates a fresh Drizzle client + underlying connection pool. Callers own
 * the returned `sql` handle and are responsible for closing it (e.g.
 * `sql.end()`), so tests and short-lived scripts don't leak connections.
 */
export function createDb(connectionString: string): { db: Db; sql: postgres.Sql } {
  const sql = postgres(connectionString);
  const db = drizzle(sql, { schema });
  return { db, sql };
}

export { schema };
