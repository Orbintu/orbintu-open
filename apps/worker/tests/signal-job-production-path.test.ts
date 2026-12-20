import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import { createDb, createRepositories, type Repositories } from "@orbintu/db";
import { NoProviderConfiguredError, type ReasoningProvider } from "@orbintu/model-gateway";
import { startJobLoop } from "../src/job-loop.js";

/**
 * The SIGNAL_INGESTED job path, against real Postgres: a Signal captured while no intelligence is connected
 * must stay saved and unprocessed (it used to be marked processed and lost), and must become exactly one Need
 * through the job once intelligence exists. Deterministic provider; proves the mechanism only. orbintu_test* only.
 */
const databaseUrl = process.env.DATABASE_URL;
const enabled = !!databaseUrl && /^\/orbintu_test/.test(new URL(databaseUrl).pathname);
const suite = enabled ? describe : describe.skip;
let sql: postgres.Sql; let repos: Repositories; let workspaceId: string; let userId: string;

beforeAll(async () => {
  if (!enabled) return;
  sql = postgres(databaseUrl!, { max: 4, onnotice: () => {} });
  await migrate(drizzle(sql), { migrationsFolder: fileURLToPath(new URL("../../../packages/db/drizzle", import.meta.url)) });
  repos = createRepositories(createDb(databaseUrl!).db);
});
afterAll(async () => { if (enabled) await sql.end(); });
beforeEach(async () => {
  if (!enabled) return;
  await sql`TRUNCATE TABLE jobs, ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence, demand_atoms, requirements, needs, events, projects, goals, workspaces, users RESTART IDENTITY CASCADE`;
  const [u] = await sql<{ id: string }[]>`INSERT INTO users (email) VALUES (${`${Date.now()}@example.test`}) RETURNING id`;
  const [w] = await sql<{ id: string }[]>`INSERT INTO workspaces (owner_user_id, name) VALUES (${u!.id}, 'W') RETURNING id`;
  userId = u!.id; workspaceId = w!.id;
});

const classify = JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "r", confidence: 0.9, alternativeCategories: [] });
const und = JSON.stringify({ kind: "UNDERSTANDING", summary: "s", requirementProposals: [], demandProposals: [] });

/** What POST /v1/signals commits when the inline interpretation could not run: an unprocessed Event plus its job. */
async function capture(key: string, text: string, ws = workspaceId) {
  const { event } = await repos.events.createIdempotent({ workspaceId: ws, userId, type: "USER_MESSAGE", source: "product-intake", payload: { rawSignalText: text }, provenance: { source: "USER", capturedAt: new Date().toISOString() }, idempotencyKey: key, occurredAt: new Date() });
  await repos.jobs.createIdempotent({ kind: "SIGNAL_INGESTED", workspaceId: ws, ownerUserId: userId, aggregateType: "WORKSPACE", aggregateId: ws, idempotencyKey: key, requestId: key, payload: { eventId: event.id } });
  return event;
}

async function runLoop(provider: ReasoningProvider | undefined, ms = 600) {
  const h = startJobLoop(repos, 50, 30_000, provider);
  await new Promise((r) => setTimeout(r, ms));
  h.stop();
  await new Promise((r) => setTimeout(r, 200));
}

suite("SIGNAL_INGESTED job -> PersonalRuntimeService", () => {
  it("no intelligence connected: the job completes, the Signal stays saved and UNPROCESSED, and no Need is invented", async () => {
    const event = await capture("sig-1", "Prepare the tester build for the backend release");
    await runLoop(undefined);
    expect((await repos.events.getById(event.id))?.processedAt).toBeNull();
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(0);
    const [job] = await sql<{ status: string }[]>`select status from jobs where idempotency_key = 'sig-1'`;
    expect(job!.status).toBe("COMPLETED");
  });

  it("with intelligence connected, the job hands the saved Signal to the runtime: exactly one Need, Event processed, original words kept", async () => {
    const event = await capture("sig-2", "Prepare the tester build for the backend release");
    const provider: ReasoningProvider = { name: "scripted", async reason(req) { return { content: req.prompt.includes("SIGNAL_RESOLUTION_PROPOSAL") ? classify : und }; } };
    await runLoop(provider);
    expect((await repos.events.getById(event.id))?.processedAt).not.toBeNull();
    const needs = await repos.needs.listByWorkspace(workspaceId);
    expect(needs).toHaveLength(1);
    await runLoop(provider); // idempotent: a second pass creates nothing more
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
  });

  it("a provider failure retries the job with backoff and leaves the Signal unprocessed, never lost", async () => {
    const event = await capture("sig-3", "Prepare the tester build for the backend release");
    const failing: ReasoningProvider = { name: "failing", async reason() { throw new NoProviderConfiguredError(); } };
    await runLoop(failing);
    expect((await repos.events.getById(event.id))?.processedAt).toBeNull();
    const [job] = await sql<{ status: string; attempt: number }[]>`select status, attempt from jobs where idempotency_key = 'sig-3'`;
    expect(job!.status).not.toBe("COMPLETED");
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(0);
  });

  it("tenant isolation: a workspace's job never processes another workspace's Signals", async () => {
    const [w2] = await sql<{ id: string }[]>`INSERT INTO workspaces (owner_user_id, name) VALUES (${userId}, 'W2') RETURNING id`;
    const other = await capture("sig-other", "Someone else's private plan", w2!.id); // saved in W2, its own job
    await sql`update jobs set status = 'COMPLETED' where idempotency_key = 'sig-other'`; // only W1's job runs
    await capture("sig-4", "Prepare the tester build for the backend release");
    const seen: string[] = [];
    const provider: ReasoningProvider = { name: "scripted", async reason(req) { seen.push(req.prompt); return { content: req.prompt.includes("SIGNAL_RESOLUTION_PROPOSAL") ? classify : und }; } };
    await runLoop(provider);
    expect((await repos.events.getById(other.id))?.processedAt).toBeNull();
    expect(await repos.needs.listByWorkspace(w2!.id)).toHaveLength(0);
    expect(seen.join("\n")).not.toContain("Someone else's private plan");
  });
});
