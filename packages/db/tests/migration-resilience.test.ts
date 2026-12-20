import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireDatabaseUrl } from "./helpers.js";

let databaseUrl: string;

beforeAll(() => {
  databaseUrl = requireDatabaseUrl();
});

/**
 * PR51 migration failure / partial failure readiness: drizzle's
 * postgres-js migrator runs every pending migration file inside one
 * real database transaction (see `drizzle-orm/pg-core/dialect.js`'s
 * `migrate` — `session.transaction(async (tx) => { for (const migration
 * of migrations) ... })`). This test does not assume that from reading
 * the library's source; it proves it against a real, disposable
 * database: a migration set with one valid statement followed by one
 * deliberately invalid statement must leave *neither* applied, and must
 * record *no* row in `__drizzle_migrations` for either — a genuine
 * "partial failure never happens" guarantee, not a described intention.
 */
describe("Migration failure / partial failure (PR51)", () => {
  it("rolls back an entire pending migration batch on any statement failure, leaving no partial schema change and no journal entry", async () => {
    const dbName = `orbintu_migration_fail_test_${randomUUID().replace(/-/g, "")}`;
    const adminSql = postgres(databaseUrl, { max: 1 });
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "orbintu-migrations-"));

    try {
      await adminSql.unsafe(`CREATE DATABASE "${dbName}"`);

      await mkdir(path.join(tmpDir, "meta"), { recursive: true });
      await writeFile(
        path.join(tmpDir, "meta", "_journal.json"),
        JSON.stringify({ version: "7", dialect: "postgresql", entries: [{ idx: 0, version: "7", when: 1, tag: "0000_valid_then_broken", breakpoints: true }] }),
      );
      await writeFile(
        path.join(tmpDir, "0000_valid_then_broken.sql"),
        [
          "CREATE TABLE valid_table_should_not_survive (id uuid PRIMARY KEY DEFAULT gen_random_uuid());",
          "--> statement-breakpoint",
          "THIS IS NOT VALID SQL AND MUST FAIL;",
        ].join("\n"),
      );

      const targetUrl = new URL(databaseUrl);
      targetUrl.pathname = `/${dbName}`;
      const targetSql = postgres(targetUrl.toString(), { max: 1 });
      const db = drizzle(targetSql);

      await expect(migrate(db, { migrationsFolder: tmpDir })).rejects.toThrow();

      const tables = await targetSql`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'valid_table_should_not_survive'
      `;
      expect(tables).toHaveLength(0);

      const journalRows = await targetSql`
        SELECT hash FROM drizzle.__drizzle_migrations
      `.catch(() => [] as unknown[]);
      expect(journalRows).toHaveLength(0);

      await targetSql.end();
    } finally {
      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => undefined);
      await adminSql.end();
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
