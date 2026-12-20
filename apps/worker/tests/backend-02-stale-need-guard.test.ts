import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import { createDb, createRepositories, type Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { startJobLoop } from "../src/job-loop.js";

/**
 * BACKEND-02 — the real staleness gap the audit for this milestone found: a `NEED_REQUIREMENTS_FORM` job
 * already queued when the founder CANCELs the Need (the real CONTINUE/CORRECT/CANCEL path, `stopNeedByUser`)
 * used to have no status check at all, and would still run `formInitialRequirements` against it. Proves the
 * fix directly, against real Postgres and the real job loop — not a mock of `handleNeedRequirementsForm`.
 * orbintu_test* only.
 */
const databaseUrl = process.env.DATABASE_URL;
const enabled = !!databaseUrl && /^\/orbintu_test/.test(new URL(databaseUrl).pathname);
const suite = enabled ? describe : describe.skip;
let sql: postgres.Sql;
let repos: Repositories;
let workspaceId: string;
let userId: string;

beforeAll(async () => {
  if (!enabled) return;
  sql = postgres(databaseUrl!, { max: 4, onnotice: () => {} });
  await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL("../../../packages/db/drizzle", import.meta.url)) });
  repos = createRepositories(createDb(databaseUrl!).db);
});
afterAll(async () => {
  if (enabled) await sql.end();
});
beforeEach(async () => {
  if (!enabled) return;
  await sql`TRUNCATE TABLE jobs, ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence, demand_atoms, requirements, needs, events, decision_queue_entries, projects, goals, workspaces, users RESTART IDENTITY CASCADE`;
  const [u] = await sql<{ id: string }[]>`INSERT INTO users (email) VALUES (${`${Date.now()}@example.test`}) RETURNING id`;
  const [w] = await sql<{ id: string }[]>`INSERT INTO workspaces (owner_user_id, name) VALUES (${u!.id}, 'W') RETURNING id`;
  userId = u!.id;
  workspaceId = w!.id;
});

const understanding = JSON.stringify({ kind: "UNDERSTANDING", summary: "s", requirementProposals: [{ kind: "REQUIREMENT_PROPOSAL", description: "This must never be formed" }], demandProposals: [] });
const provider: ReasoningProvider = { name: "scripted", async reason() { return { content: understanding }; } };

async function runLoop(p: ReasoningProvider | undefined, ms = 400) {
  const h = startJobLoop(repos, 50, 30_000, p);
  await new Promise((r) => setTimeout(r, ms));
  h.stop();
  await new Promise((r) => setTimeout(r, 100));
}

suite("BACKEND-02: NEED_REQUIREMENTS_FORM refuses a stale (CANCELLED/COMPLETED) Need", () => {
  it("a job queued before cancellation does not resurrect the Need with new Requirements", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Will be cancelled", status: "UNDERSTANDING" });
    await repos.jobs.createIdempotent({ kind: "NEED_REQUIREMENTS_FORM", workspaceId, needId: need.id, aggregateType: "NEED", aggregateId: need.id, idempotencyKey: `requirement-formation:${need.id}`, payload: { needId: need.id } });

    // The real CONTINUE/CORRECT/CANCEL transition (not a raw status write) — same mechanism `stopNeedByUser` uses.
    await repos.needs.updateWithVersion(need.id, need.stateVersion, { status: "CANCELLED" });

    await runLoop(provider);

    expect(await repos.requirements.listByNeed(need.id)).toHaveLength(0);
    const [job] = await sql<{ status: string }[]>`SELECT status FROM jobs WHERE kind = 'NEED_REQUIREMENTS_FORM' AND need_id = ${need.id}`;
    expect(job!.status).toBe("COMPLETED"); // refused quietly, not stuck retrying forever
  });

  it("a COMPLETED Need is refused the same way", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Will be completed", status: "VERIFYING" });
    await repos.jobs.createIdempotent({ kind: "NEED_REQUIREMENTS_FORM", workspaceId, needId: need.id, aggregateType: "NEED", aggregateId: need.id, idempotencyKey: `requirement-formation:${need.id}`, payload: { needId: need.id } });
    await repos.needs.updateWithVersion(need.id, need.stateVersion, { status: "COMPLETED" });

    await runLoop(provider);

    expect(await repos.requirements.listByNeed(need.id)).toHaveLength(0);
  });

  it("a live (non-terminal) Need is unaffected: Requirements still form normally", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Still live", status: "UNDERSTANDING" });
    await repos.jobs.createIdempotent({ kind: "NEED_REQUIREMENTS_FORM", workspaceId, needId: need.id, aggregateType: "NEED", aggregateId: need.id, idempotencyKey: `requirement-formation:${need.id}`, payload: { needId: need.id } });

    await runLoop(provider);

    const requirements = await repos.requirements.listByNeed(need.id);
    expect(requirements).toHaveLength(1);
    expect(requirements[0]!.description).toBe("This must never be formed"); // (the fixture's own description string — proves this specific case DOES form, contrasting with the two guard cases above)
  });
});
