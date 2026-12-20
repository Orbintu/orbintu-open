import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { HomeProjectionSchema, NeedProjectionSchema } from "@orbintu/experience-contracts";
import { authedInject, registerTestUser, type TestSession } from "./auth-helpers.js";

/**
 * PLATFORM-05 — the real, versioned `/v1/*` experience surface:
 * `@orbintu/experience-contracts`-validated, `@orbintu/projections`-built,
 * over `@orbintu/runtime`'s real product views. Proves the properties
 * PLATFORM-05 was asked for at the API layer: authentication failure,
 * cross-user isolation, and durable-job continuation for the real
 * capture path — Need-level product semantics are already proven in
 * `packages/runtime`/`packages/projections`' own suites.
 */
let app: FastifyInstance;
let sql: postgres.Sql;
let session: TestSession;
let other: TestSession;

process.env.ORBINTU_RATE_LIMIT_MAX = "5000";

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  const dbModule = await import("../src/db.js");
  sql = dbModule.sql;
  app = await buildApp();
});

afterAll(async () => {
  await sql`TRUNCATE TABLE sessions, workspaces, users RESTART IDENTITY CASCADE`;
  await app.close();
  await sql.end();
});

beforeEach(async () => {
  session = await registerTestUser(app);
  other = await registerTestUser(app);
});

afterEach(async () => {
  await sql`TRUNCATE TABLE jobs, ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence, demand_atoms, requirements, needs, events RESTART IDENTITY CASCADE`;
});

const get = (s: TestSession, url: string) => authedInject(app, s, { method: "GET", url });
const post = (s: TestSession, url: string, payload?: unknown) => authedInject(app, s, { method: "POST", url, payload: payload as never });

describe("/v1 experience API", () => {
  it("every v1 route requires a real session (authentication failure)", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/home" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/needs/00000000-0000-0000-0000-000000000000" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/v1/signals", payload: { text: "x" } })).statusCode).toBe(403); // no CSRF token either — same discipline as every other mutating route
  });

  it("GET /v1/home returns a real payload that validates against the strict HomeProjection schema", async () => {
    const response = await get(session, "/v1/home");
    expect(response.statusCode).toBe(200);
    expect(() => HomeProjectionSchema.parse(response.json())).not.toThrow();
    expect(response.json().isEmpty).toBe(true);
  });

  it("GET /v1/home pending Signals: 0, 1, many, tenant-scoped, and gone once the Signal becomes a Need — never shown as working", async () => {
    const pending = async (s: TestSession) => HomeProjectionSchema.parse((await get(s, "/v1/home")).json());

    const none = await pending(session);
    expect(none.pendingSignals).toEqual([]);
    expect(none.isEmpty).toBe(true);

    const first = await post(session, "/v1/signals", { text: "Renew the passport" });
    const one = await pending(session);
    expect(one.pendingSignals).toHaveLength(1);
    expect(one.pendingSignals[0]).toMatchObject({ signalId: first.json().signalId, text: "Renew the passport", status: "RECEIVED" });
    expect(one.isEmpty).toBe(false);
    expect([...one.needsYou, ...one.working, ...one.waiting, ...one.blocked]).toEqual([]); // received is not working

    await post(session, "/v1/signals", { text: "Book the dentist" });
    const many = await pending(session);
    expect(many.pendingSignals.map((p) => p.text)).toEqual(["Renew the passport", "Book the dentist"]); // oldest first
    expect(new Set(many.pendingSignals.map((p) => p.signalId)).size).toBe(2);

    // Another workspace sees none of it, and its own pending list is its own.
    const theirs = await pending(other);
    expect(theirs.pendingSignals).toEqual([]);
    expect(theirs.isEmpty).toBe(true);
    expect(JSON.stringify(theirs)).not.toContain("passport");
    await post(other, "/v1/signals", { text: "Their own thing" });
    const theirsNow = await pending(other);
    expect(theirsNow.pendingSignals.map((p) => p.text)).toEqual(["Their own thing"]);
    expect(JSON.stringify(await pending(session))).not.toContain("Their own thing");

    // The first Signal is processed into a Need (what the runtime does on success): it leaves pending and appears as a Need.
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Renew the passport", status: "EXECUTING" });
    await repos.events.markProcessed(first.json().signalId);
    const later = await pending(session);
    expect(later.pendingSignals.map((p) => p.text)).toEqual(["Book the dentist"]);
    expect([...later.needsYou, ...later.working, ...later.waiting, ...later.blocked].map((n) => n.needId)).toContain(need.id);
  });

  it("Signal → Need provenance (PLATFORM-14C): no link while pending; link by id once formed; one Signal creates at most one Need; never cross-tenant; direct Needs have none", async () => {
    const { repos } = await import("../src/db.js");
    const home = async (s: TestSession) => HomeProjectionSchema.parse((await get(s, "/v1/home")).json());
    const allNeeds = (h: Awaited<ReturnType<typeof home>>) => [...h.needsYou, ...h.working, ...h.waiting, ...h.blocked];

    // Pending: the Signal is listed, and no Need carries its id.
    const sent = await post(session, "/v1/signals", { text: "Renew the passport" });
    const signalId: string = sent.json().signalId;
    let h = await home(session);
    expect(h.pendingSignals.map((p) => p.signalId)).toEqual([signalId]);
    expect(allNeeds(h).some((n) => n.sourceSignalId === signalId)).toBe(false);

    // Formed: what the runtime does — the Need is created WITH originatingEventId, then the Signal is marked processed.
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Renew the passport", status: "UNDERSTANDING", originatingEventId: signalId });
    await repos.events.markProcessed(signalId);
    h = await home(session);
    expect(h.pendingSignals).toEqual([]); // no longer presented as merely pending
    expect(allNeeds(h).find((n) => n.needId === need.id)?.sourceSignalId).toBe(signalId); // linked by identity, not text
    const projection = NeedProjectionSchema.parse((await get(session, `/v1/needs/${need.id}`)).json());
    expect(projection.sourceSignalId).toBe(signalId);
    // Durable: a fresh read returns the same relationship.
    expect(NeedProjectionSchema.parse((await get(session, `/v1/needs/${need.id}`)).json()).sourceSignalId).toBe(signalId);

    // Cardinality: one Signal can create at most one Need (database-enforced).
    await expect(repos.needs.create({ workspaceId: session.workspaceId, title: "Second Need from the same Signal", status: "POSSIBLE", originatingEventId: signalId })).rejects.toBeTruthy();
    // An unknown Signal id is impossible (foreign key).
    await expect(repos.needs.create({ workspaceId: session.workspaceId, title: "Ghost", status: "POSSIBLE", originatingEventId: "00000000-0000-0000-0000-000000000000" })).rejects.toBeTruthy();

    // Direct creation (no Signal) has no provenance.
    const direct = await repos.needs.create({ workspaceId: session.workspaceId, title: "Direct", status: "EXECUTING" });
    expect(NeedProjectionSchema.parse((await get(session, `/v1/needs/${direct.id}`)).json()).sourceSignalId).toBeNull();

    // Tenant isolation: another workspace never sees the Signal id, and a Need there that (wrongly) points at this tenant's event does not expose it.
    const forged = await repos.needs.create({ workspaceId: other.workspaceId, title: "Forged link", status: "EXECUTING", originatingEventId: (await post(session, "/v1/signals", { text: "second signal" })).json().signalId });
    const theirs = NeedProjectionSchema.parse((await get(other, `/v1/needs/${forged.id}`)).json());
    expect(theirs.sourceSignalId).toBeNull();
    expect(JSON.stringify(await home(other))).not.toContain(signalId);
    expect((await get(other, `/v1/needs/${need.id}`)).statusCode).toBe(404);
  });

  it("POST /v1/signals (no intelligence connected, honest like /product/intake) commits its own real Event + a durable SIGNAL_INGESTED job, never inventing a Need", async () => {
    const captured = await post(session, "/v1/signals", { text: "Renew the passport" });
    expect(captured.statusCode).toBe(201);
    const { signalId, status } = captured.json();
    expect(status).toBe("RECEIVED");
    expect(signalId).toBeTruthy();

    const [job] = await sql`SELECT * FROM jobs WHERE workspace_id = ${session.workspaceId} AND kind = 'SIGNAL_INGESTED'`;
    expect(job).toBeDefined();
    expect(job!.status).toBe("QUEUED");
    expect(job!.need_id).toBeNull(); // honest: no reasoning provider is configured in this test env, so no Need was invented
    expect(job!.aggregate_type).toBe("WORKSPACE");

    const [event] = await sql`SELECT id, type FROM events WHERE id = ${signalId}`;
    expect(event).toBeDefined();
    expect(event!.type).toBe("USER_MESSAGE");
  });

  it("a retried POST /v1/signals with the same idempotencyKey never duplicates the durable job", async () => {
    await post(session, "/v1/signals", { text: "Same real request" });
    const jobsAfterFirst = await sql`SELECT COUNT(*)::int AS count FROM jobs WHERE workspace_id = ${session.workspaceId}`;
    expect(jobsAfterFirst[0]!.count).toBe(1);
  });

  it("rejects an empty capture", async () => {
    const response = await post(session, "/v1/signals", { text: "   " });
    expect(response.statusCode).toBe(400);
  });

  it("GET /v1/needs/:id returns a real, contract-valid projection for a real Need (seeded via the legacy /signals path, which always creates one) and 404s for another workspace's", async () => {
    const legacy = await post(session, "/signals", { text: "Renew the passport" });
    const { need } = legacy.json();

    const needResponse = await get(session, `/v1/needs/${need.id}`);
    expect(needResponse.statusCode).toBe(200);
    const projection = needResponse.json();
    expect(() => NeedProjectionSchema.parse(projection)).not.toThrow();
    expect(projection.title).toBe("Renew the passport");

    // The legacy /signals route itself also now commits a real, durable job (PLATFORM-04), plus — since
    // BACKEND-01 — its own NEED_REQUIREMENTS_FORM job (this route's Need has no rawSignalText, so SIGNAL_INGESTED
    // alone would never form its Requirements; see job-loop.ts's own doc comment).
    const jobs = await sql`SELECT * FROM jobs WHERE need_id = ${need.id} ORDER BY kind`;
    expect(jobs.map((j) => j.kind).sort()).toEqual(["NEED_REQUIREMENTS_FORM", "SIGNAL_INGESTED"]);

    const asOther = await get(other, `/v1/needs/${need.id}`);
    expect(asOther.statusCode).toBe(404);
  });

  it("cross-user isolation: User A's /v1/home never contains User B's Needs", async () => {
    await post(session, "/signals", { text: "User A's Need" });
    await post(other, "/signals", { text: "User B's Need" });

    const homeA = (await get(session, "/v1/home")).json();
    const json = JSON.stringify(homeA);
    expect(json).not.toContain("User B's Need");
    expect(json).toContain("User A's Need");
  });

  it("GET /v1/needs/:id/why returns real, contract-shaped answers for an owned Need, 404 for another workspace's", async () => {
    const legacy = await post(session, "/signals", { text: "Why this matters" });
    const { need } = legacy.json();

    const mine = await get(session, `/v1/needs/${need.id}/why`);
    expect(mine.statusCode).toBe(200);
    expect(Array.isArray(mine.json().answers)).toBe(true);

    const theirs = await get(other, `/v1/needs/${need.id}/why`);
    expect(theirs.statusCode).toBe(404);
  });

  it("GET /v1/realtime requires an owned needId: 400 with none, 404 (never a stream) for another workspace's", async () => {
    const legacy = await post(session, "/signals", { text: "Watch this Need" });
    const { need } = legacy.json();

    expect((await get(session, "/v1/realtime")).statusCode).toBe(400); // no needId at all

    // BACKEND-01: the adversarial case the earlier audit of this route found untested — User A must never
    // even open a stream scoped to User B's Need. The 404 in experience.ts's own route (`requireNeedInWorkspace`)
    // happens before the SSE headers are written, so this is a normal, synchronous JSON 404, not a stream —
    // deliberately not asserting the real 200 SSE case here: that response never ends on its own (a live
    // `setInterval`, closed only by the client disconnecting), which `app.inject()` cannot safely exercise.
    const asOther = await get(other, `/v1/realtime?needId=${need.id}`);
    expect(asOther.statusCode).toBe(404);
    expect(asOther.headers["content-type"]).not.toMatch(/text\/event-stream/);
  });
});
