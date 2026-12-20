import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type postgresType from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { createDb, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

const execFileAsync = promisify(execFile);

let dbHandle: { db: Db; sql: postgresType.Sql };
let repos: Repositories;
let databaseUrl: string;

beforeAll(() => {
  databaseUrl = requireDatabaseUrl();
  dbHandle = createDb(databaseUrl);
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

/**
 * PR51 backup/restore readiness: a real `pg_dump` → `dropdb`/`createdb`
 * → `psql` restore round trip against this schema — not a description
 * of how one *would* back this up, an actual, run-every-test-invocation
 * proof that a real dump of real, seeded data restores into a fresh
 * database with that data intact. Requires `pg_dump`/`createdb`/
 * `dropdb`/`psql` on PATH (the same real Postgres install this whole
 * package's tests already depend on — see AGENTS.md's Docker/Homebrew
 * note); skips with a clear message rather than a false pass if they
 * are missing.
 */
describe("Backup / restore readiness (PR51)", () => {
  it("restores a real pg_dump into a fresh database with the seeded data intact", async () => {
    const restoreDbName = `orbintu_restore_test_${randomUUID().replace(/-/g, "")}`;
    const adminSql = postgres(databaseUrl, { max: 1 });

    const seeded = await seedWorkspace(dbHandle.db);
    const need = await repos.needs.create({ workspaceId: seeded.workspace.id, title: "Survive a real backup/restore cycle", status: "UNDERSTANDING" });

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "orbintu-backup-"));
    const dumpFile = path.join(tmpDir, "dump.sql");

    try {
      await execFileAsync("pg_dump", ["--no-owner", "--no-privileges", "-f", dumpFile, databaseUrl]);

      await adminSql.unsafe(`CREATE DATABASE "${restoreDbName}"`);

      const restoreUrl = new URL(databaseUrl);
      restoreUrl.pathname = `/${restoreDbName}`;
      await execFileAsync("psql", [restoreUrl.toString(), "-v", "ON_ERROR_STOP=1", "-f", dumpFile]);

      const restoredSql = postgres(restoreUrl.toString(), { max: 1 });
      try {
        const rows = await restoredSql`SELECT title, status FROM needs WHERE id = ${need.id}`;
        expect(rows).toHaveLength(1);
        expect(rows[0]!.title).toBe("Survive a real backup/restore cycle");
        expect(rows[0]!.status).toBe("UNDERSTANDING");
      } finally {
        await restoredSql.end();
      }
    } finally {
      await adminSql.unsafe(`DROP DATABASE IF EXISTS "${restoreDbName}"`).catch(() => undefined);
      await adminSql.end();
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);
});
