import postgres from "postgres";
import { assertTestDatabaseUrl } from "../../db/scripts/test-database-guard";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";

export default async function setup() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      [
        "DATABASE_URL is required to run packages/work-compiler tests against a real Postgres instance.",
        "Start one with:",
        "  docker compose -f infra/docker-compose.yml up -d",
        "then run:",
        "  DATABASE_URL=postgres://orbintu:orbintu@localhost:5432/orbintu_test pnpm --dir packages/work-compiler test",
      ].join("\n"),
    );
  }

  assertTestDatabaseUrl(databaseUrl);

  const sql = postgres(databaseUrl, { max: 1 });
  const db = drizzle(sql);
  const migrationsFolder = fileURLToPath(new URL("../../db/drizzle", import.meta.url));
  await migrate(db, { migrationsFolder });
  await sql.end();
}
