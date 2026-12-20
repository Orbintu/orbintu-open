/**
 * ORBINTU REAL-2 — real-resource probe (observe-only).
 *
 * Runs the controlled readiness experiment against the ACTUAL ORBINTU
 * repository this script lives in: an authorized repository Resource, real
 * file facts, git HEAD, and registered typecheck/build/test observers, through
 * the normal Requirement -> Demand -> B -> I -> Evidence path. The semantic
 * layer is a SCRIPTED fixture R, so this proves the resource/truth MECHANISM
 * only — REALITY_LEVEL stays R0. No source is edited, nothing is committed,
 * pushed or deployed; the observer commands may create their normal build
 * artifacts.
 *
 * SAFETY: only ever runs against a database literally named "orbintu_test".
 *
 * Usage:
 *   DATABASE_URL=postgres://orbintu:orbintu@localhost:5432/orbintu_test \
 *     pnpm --filter @orbintu/runtime run real2:probe
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, createRepositories } from "@orbintu/db";
import { renderGroundedObservationReport, runReal2Experiment } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required.");
const dbName = new URL(databaseUrl).pathname.replace(/^\//, "");
if (dbName !== "orbintu_test") throw new Error(`Refusing to run: DATABASE_URL points at database "${dbName}", not "orbintu_test".`);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

async function main(): Promise<void> {
  const { db, sql } = createDb(databaseUrl!);
  const repos = createRepositories(db);
  const user = await repos.users.create({ email: `real2-probe-${Date.now()}@orbintu.test` });
  const workspace = await repos.workspaces.create({ ownerUserId: user.id, name: "REAL-2 probe workspace" });
  const started = Date.now();
  const result = await runReal2Experiment(repos, { workspaceId: workspace.id, repoRoot });
  console.log(renderGroundedObservationReport(result.report));
  console.log(JSON.stringify({
    probe: "REAL-2", repository: repoRoot, semantics: "FIXTURE_CONTROLLED_R", realityLevel: "R0", elapsedMs: Date.now() - started,
    requirements: result.report.map((g) => ({ requirement: g.description, status: g.status })), counts: result.counts, resourcesMaterialized: result.resourcesMaterialized,
  }, null, 2));
  await sql.end();
}
main().catch((error) => { console.error(error); process.exit(1); });
