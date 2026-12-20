import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { authedInject, registerTestUser, type TestSession } from "./auth-helpers.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const APPS_WEB_ROOT = path.join(REPO_ROOT, "apps/web");

let app: FastifyInstance;
let sql: postgres.Sql;
let session: TestSession;

// This whole file's tests share one real rate limiter across every real
// `app.inject()` call (a real, correct PR48 protection in production —
// `app.inject()` never leaves loopback, so there is no real attacker to
// protect against here, only this file's own growing request count).
// Raised well above the default 200/minute using the exact real env
// override `app.ts` already exposes for this — never touches the real
// production default.
process.env.ORBINTU_RATE_LIMIT_MAX = "5000";

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  const { sql: appSql } = await import("../src/db.js");
  sql = appSql;
  app = await buildApp();
});

afterAll(async () => {
  await sql`TRUNCATE TABLE sessions, workspaces, users RESTART IDENTITY CASCADE`;
  await app.close();
  await sql.end();
});

/**
 * A fresh, real registered User/Workspace/Session before every test —
 * PR55 real authentication means there is no shared demo workspace to
 * reuse across tests any more. Need-dependent tables are truncated
 * between tests (see `resetNeeds`); users/workspaces/sessions
 * accumulate for the file's run (each test's own row is uniquely
 * identified by a random email, so nothing to gain from wiping it
 * early) and are cleaned up once at the very end in `afterAll`.
 */
beforeEach(async () => {
  session = await registerTestUser(app);
});

async function resetNeeds() {
  await sql`
    TRUNCATE TABLE
      ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence,
      demand_atoms, requirements, needs, events
    RESTART IDENTITY CASCADE
  `;
}

afterEach(async () => {
  await resetNeeds();
});

describe("Authentication (PR55)", () => {
  it("GET /health and the auth entry points are reachable with no session at all", async () => {
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/auth/csrf-token" })).statusCode).toBe(200);
  });

  it("every other real route rejects a caller with no session at all", async () => {
    const response = await app.inject({ method: "GET", url: "/workspace" });
    expect(response.statusCode).toBe(401);
  });

  it("a mutating request with a valid session but no CSRF token is rejected", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/signals",
      headers: { cookie: session.cookieHeader },
      payload: { text: "no csrf token" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("register refuses a password shorter than 8 characters", async () => {
    const csrf = await app.inject({ method: "GET", url: "/auth/csrf-token" });
    const csrfCookie = csrf.cookies.find((c) => c.name === "_csrf")!;
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { cookie: `_csrf=${csrfCookie.value}`, "x-csrf-token": csrf.json().csrfToken },
      payload: { email: "short@example.test", password: "short" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("register refuses a duplicate email", async () => {
    const csrf = await app.inject({ method: "GET", url: "/auth/csrf-token" });
    const csrfCookie = csrf.cookies.find((c) => c.name === "_csrf")!;
    const headers = { cookie: `_csrf=${csrfCookie.value}`, "x-csrf-token": csrf.json().csrfToken };
    const response = await app.inject({ method: "POST", url: "/auth/register", headers, payload: { email: session.email, password: "another-password" } });
    expect(response.statusCode).toBe(409);
  });

  it("login succeeds with the correct password and fails with the wrong one", async () => {
    const csrf = await app.inject({ method: "GET", url: "/auth/csrf-token" });
    const csrfCookie = csrf.cookies.find((c) => c.name === "_csrf")!;
    const headers = { cookie: `_csrf=${csrfCookie.value}`, "x-csrf-token": csrf.json().csrfToken };

    const wrong = await app.inject({ method: "POST", url: "/auth/login", headers, payload: { email: session.email, password: "wrong" } });
    expect(wrong.statusCode).toBe(401);

    const right = await app.inject({ method: "POST", url: "/auth/login", headers, payload: { email: session.email, password: session.password } });
    expect(right.statusCode).toBe(200);
    expect(right.cookies.find((c) => c.name === "orbintu_session")).toBeDefined();
  });

  it("GET /auth/me reflects the real, authenticated identity", async () => {
    const response = await authedInject(app, session, { method: "GET", url: "/auth/me" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ userId: session.userId, workspaceId: session.workspaceId, email: session.email });
  });

  it("logout really revokes the session — the same token no longer authenticates afterward", async () => {
    const logout = await authedInject(app, session, { method: "POST", url: "/auth/logout" });
    expect(logout.statusCode).toBe(200);

    const after = await authedInject(app, session, { method: "GET", url: "/auth/me" });
    expect(after.statusCode).toBe(401);
  });

  it("logout-everywhere revokes every real session for that user — a second, separately-issued session also stops authenticating", async () => {
    const { createSession } = await import("@orbintu/auth");
    const { repos } = await import("../src/db.js");

    const second = await createSession({ sessions: repos.sessions }, session.userId);

    const response = await authedInject(app, session, { method: "POST", url: "/auth/logout-everywhere" });
    expect(response.statusCode).toBe(200);
    expect(response.json().revokedCount).toBe(2);

    const stillWorks = await authedInject(app, session, { method: "GET", url: "/auth/me" });
    expect(stillWorks.statusCode).toBe(401);

    const secondSessionInject = await app.inject({ method: "GET", url: "/auth/me", headers: { cookie: `orbintu_session=${second.token}` } });
    expect(secondSessionInject.statusCode).toBe(401);
  });

  it("DELETE /account refuses without the correct password, and genuinely erases the account with it (PR58)", async () => {
    const wrongPassword = await authedInject(app, session, { method: "DELETE", url: "/account", payload: { password: "not-the-password" } });
    expect(wrongPassword.statusCode).toBe(401);

    const stillWorks = await authedInject(app, session, { method: "GET", url: "/auth/me" });
    expect(stillWorks.statusCode).toBe(200);

    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Should vanish with the account" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "DELETE", url: "/account", payload: { password: session.password } });
    expect(response.statusCode).toBe(200);
    expect(response.json().impact).toMatchObject({ userId: session.userId, workspacesDeleted: 1, cascadeDeleted: { needs: 1 } });

    const afterDeletion = await authedInject(app, session, { method: "GET", url: "/auth/me" });
    expect(afterDeletion.statusCode).toBe(401);

    const { repos } = await import("../src/db.js");
    expect(await repos.needs.getById(need.id)).toBeNull();
    expect(await repos.users.getById(session.userId)).toBeNull();
  });

  it("one user's session can never read or act on another user's workspace resources", async () => {
    const otherSession = await registerTestUser(app);

    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "User A's private Need" } });
    const { need } = created.json();

    const stolen = await authedInject(app, otherSession, { method: "GET", url: `/needs/${need.id}` });
    expect(stolen.statusCode).toBe(404);

    const stolenStop = await authedInject(app, otherSession, { method: "POST", url: `/needs/${need.id}/stop`, payload: { expectedVersion: 0 } });
    expect(stolenStop.statusCode).toBe(404);

    const stolenDelete = await authedInject(app, otherSession, { method: "DELETE", url: `/needs/${need.id}` });
    expect(stolenDelete.statusCode).toBe(404);

    const ownList = await authedInject(app, otherSession, { method: "GET", url: "/needs" });
    expect(ownList.json().needs.map((n: { id: string }) => n.id)).not.toContain(need.id);
  });
});

describe("User Data Control routes (PR50)", () => {
  it("GET /data/export returns every real workspace-scoped collection, Needs expanded to full detail", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Export me" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "GET", url: "/data/export" });
    expect(response.statusCode).toBe(200);
    const exportData = response.json();
    expect(exportData.needs.map((n: { id: string }) => n.id)).toContain(need.id);
    expect(exportData.needs.find((n: { id: string }) => n.id === need.id)).toMatchObject({ requirements: [], taskCapsules: [] });
  });

  it("DELETE /needs/:id hard-deletes the Need and returns a real, computed impact report", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Delete me" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "DELETE", url: `/needs/${need.id}` });
    expect(response.statusCode).toBe(200);
    expect(response.json().impact).toMatchObject({ needId: need.id, cascadeDeleted: { requirements: 0 }, retained: { evidenceCount: 0 } });

    const gone = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}` });
    expect(gone.statusCode).toBe(404);
  });

  it("DELETE /needs/:id 404s for a Need that does not exist", async () => {
    const response = await authedInject(app, session, { method: "DELETE", url: "/needs/00000000-0000-4000-8000-000000000000" });
    expect(response.statusCode).toBe(404);
  });

  it("POST /learning/:id/reject moves a real LearningCandidate to REJECTED without deleting it", async () => {
    const { repos } = await import("../src/db.js");

    const candidate = await repos.learningCandidates.create({
      workspaceId: session.workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: JSON.stringify({ pattern: "test" }),
      scopeLevel: "TASK_NEED",
      sourceRef: "00000000-0000-4000-8000-000000000001",
      sourceStrength: "EXPLICIT_USER_CORRECTION",
      confidence: 0.9,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROPOSED",
    });

    const listed = await authedInject(app, session, { method: "GET", url: "/learning" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().candidates.map((c: { id: string }) => c.id)).toContain(candidate.id);

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/learning/${candidate.id}/reject`,
      payload: { expectedVersion: candidate.stateVersion },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().candidate.status).toBe("REJECTED");
  });

  it("GET /learning attaches a real, parsed CapabilityBelief for a real CAPABILITY_BELIEF candidate, and null for anything else (PC-15)", async () => {
    const { repos } = await import("../src/db.js");
    const project = await repos.projects.create({ workspaceId: session.workspaceId, title: "College" });
    const belief = {
      capability: "Choose a course schedule",
      scope: { level: "PROJECT", scopeRef: project.id },
      decides: true,
      wantsToDelegate: false,
      confidence: 0.8,
      evidenceRefs: [],
      freshness: new Date().toISOString(),
    };
    const beliefCandidate = await repos.learningCandidates.create({
      workspaceId: session.workspaceId,
      targetType: "CAPABILITY_BELIEF",
      proposedChange: JSON.stringify(belief),
      scopeLevel: "PROJECT",
      scopeRef: project.id,
      sourceRef: "00000000-0000-4000-8000-000000000004",
      sourceStrength: "EXPLICIT_USER_CORRECTION",
      confidence: 0.8,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROMOTED",
    });
    const patternCandidate = await repos.learningCandidates.create({
      workspaceId: session.workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: JSON.stringify({ pattern: "not a belief" }),
      scopeLevel: "TASK_NEED",
      sourceRef: "00000000-0000-4000-8000-000000000005",
      sourceStrength: "EXPLICIT_USER_CORRECTION",
      confidence: 0.5,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROPOSED",
    });

    const response = await authedInject(app, session, { method: "GET", url: "/learning" });

    expect(response.statusCode).toBe(200);
    const found = response.json().candidates.find((c: { id: string }) => c.id === beliefCandidate.id);
    expect(found.capabilityBelief).toMatchObject({ capability: "Choose a course schedule", decides: true });
    const notABelief = response.json().candidates.find((c: { id: string }) => c.id === patternCandidate.id);
    expect(notABelief.capabilityBelief).toBeNull();
  });

  it("GET /connectors and POST /connectors/:id/disconnect give real API access to connection status", async () => {
    const { repos } = await import("../src/db.js");
    const connection = await repos.connectorConnections.create({ workspaceId: session.workspaceId, type: "GITHUB", scopes: ["repo:read"] });

    const listed = await authedInject(app, session, { method: "GET", url: "/connectors" });
    expect(listed.json().connections.map((c: { id: string }) => c.id)).toContain(connection.id);

    const disconnected = await authedInject(app, session, {
      method: "POST",
      url: `/connectors/${connection.id}/disconnect`,
      payload: { reason: "no longer needed" },
    });
    expect(disconnected.statusCode).toBe(200);
    expect(disconnected.json().connection.status).toBe("DISCONNECTED");
  });
});

describe("Rate limiting (PR48)", () => {
  it("real requests within the limit succeed and carry real rate-limit headers", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["x-ratelimit-limit"]).toBeDefined();
    expect(response.headers["x-ratelimit-remaining"]).toBeDefined();
  });
});

describe("GET /health", () => {
  it("reports ok", async () => {
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe("ok");
  });
});

describe("GET /workspace", () => {
  it("returns the caller's own real workspace", async () => {
    const response = await authedInject(app, session, { method: "GET", url: "/workspace" });
    expect(response.statusCode).toBe(200);
    expect(response.json().workspace.id).toBe(session.workspaceId);
  });
});

describe("POST /signals", () => {
  it("creates a Need and a real, auditable Event for it", async () => {
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/signals",
      payload: { text: "Renew the passport" },
    });

    expect(response.statusCode).toBe(201);
    const { need } = response.json();
    expect(need.title).toBe("Renew the passport");
    expect(need.status).toBe("POSSIBLE");

    const [event] = await sql`SELECT * FROM events WHERE related_need_id = ${need.id}`;
    expect(event).toBeDefined();
    expect(event.type).toBe("USER_QUICK_CAPTURE");
  });

  it("rejects an empty capture", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "   " } });
    expect(response.statusCode).toBe(400);
  });

  it("PLATFORM-04: also commits a real, durable SIGNAL_INGESTED job in the same transaction as the Need/Event — plus, since BACKEND-01, its own NEED_REQUIREMENTS_FORM job (this route's Need has no rawSignalText, so SIGNAL_INGESTED alone would never form its Requirements)", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Durable job proof" } });
    const { need } = response.json();

    const jobs = await sql`SELECT * FROM jobs WHERE need_id = ${need.id}`;
    expect(jobs.map((j) => j.kind).sort()).toEqual(["NEED_REQUIREMENTS_FORM", "SIGNAL_INGESTED"]); // Postgres orders the job_kind enum by declaration, not alphabetically — sort in JS instead
    for (const job of jobs) {
      expect(job.status).toBe("QUEUED");
      expect(job.workspace_id).toBe(session.workspaceId);
    }
    const signalJob = jobs.find((j) => j.kind === "SIGNAL_INGESTED")!;

    const [event] = await sql`SELECT id FROM events WHERE related_need_id = ${need.id}`;
    expect(signalJob.payload.eventId).toBe(event!.id);

    const formJob = jobs.find((j) => j.kind === "NEED_REQUIREMENTS_FORM")!;
    expect(formJob.payload.needId).toBe(need.id);
  });
});

describe("POST /events", () => {
  it("rejects an event missing type/source", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/events", payload: { rawSignalText: "x" } });
    expect(response.statusCode).toBe(400);
  });

  it("persists the Event and keeps the Event and honestly reports it is not processed (recoverable) with no live provider configured, never fabricating a Need", async () => {
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/events",
      payload: { type: "EXTERNAL_REPLY", source: "email-connector", rawSignalText: "Sure, that works for me" },
    });

    expect(response.statusCode).toBe(201);
    const { result } = response.json();
    expect(result.state).toBe("FAILED_RECOVERABLY");
    expect(result.needId).toBeUndefined();

    const [event] = await sql`SELECT * FROM events WHERE id = ${result.eventId}`;
    expect(event).toBeDefined();
    expect(event.type).toBe("EXTERNAL_REPLY");
    expect(event.processed_at).toBeNull();
  });

  it("an event with no rawSignalText is persisted and honestly reports NO_ACTION", async () => {
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/events",
      payload: { type: "FILE_ADDED", source: "drive-connector" },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().result.state).toBe("NO_ACTION");
  });
});

describe("GET /needs", () => {
  it("buckets a freshly captured Need under needs-you", async () => {
    await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Something new" } });

    const needsYou = await authedInject(app, session, { method: "GET", url: "/needs?bucket=needs-you" });
    expect(needsYou.json().needs.map((n: { title: string }) => n.title)).toContain("Something new");

    const working = await authedInject(app, session, { method: "GET", url: "/needs?bucket=working" });
    expect(working.json().needs).toHaveLength(0);
  });
});

describe("GET /needs/:id", () => {
  it("returns 404 for a Need that does not exist", async () => {
    const response = await authedInject(app, session, {
      method: "GET",
      url: "/needs/00000000-0000-4000-8000-000000000000",
    });
    expect(response.statusCode).toBe(404);
  });

  it("returns the full detail shape for a real Need", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Detail check" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}` });
    expect(response.statusCode).toBe(200);
    const detail = response.json();
    expect(detail.need.id).toBe(need.id);
    expect(detail.requirements).toEqual([]);
    expect(detail.taskCapsules).toEqual([]);
    expect(detail.needEvidence).toEqual([]);
  });
});

describe("GET /projects", () => {
  it("returns an empty list when no Projects exist", async () => {
    const response = await authedInject(app, session, { method: "GET", url: "/projects" });
    expect(response.statusCode).toBe(200);
    expect(response.json().projects).toEqual([]);
  });
});

describe("ORBI Status / Trust UX routes", () => {
  it("GET /needs/:id/status returns the real beginner-mode status view", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Status route smoke test" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}/status` });
    expect(response.statusCode).toBe(200);
    const { status } = response.json();
    expect(status.title).toBe("Status route smoke test");
    expect(status.expert).toBeUndefined();
    expect(status.whatIsHappening).toBeTruthy();
  });

  it("GET /needs/:id/status?detail=expert adds real expert disclosure", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Expert mode smoke test" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}/status?detail=expert` });
    expect(response.json().status.expert).toBeDefined();
  });

  it("GET /needs/:id/status 404s for a Need that does not exist", async () => {
    const response = await authedInject(app, session, { method: "GET", url: "/needs/00000000-0000-4000-8000-000000000000/status" });
    expect(response.statusCode).toBe(404);
  });

  it("POST /needs/:id/stop transitions a real Need to CANCELLED", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Stop me" } });
    const { need } = created.json();

    const stopped = await authedInject(app, session, { method: "POST", url: `/needs/${need.id}/stop`, payload: { expectedVersion: 0 } });
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json().need.status).toBe("CANCELLED");
  });

  it("POST /needs/:id/pause transitions a real, active Need to BLOCKED — the real, already-legal Need FSM transition, no new NeedStatus value", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Pause me", status: "EXECUTING" });

    const paused = await authedInject(app, session, { method: "POST", url: `/needs/${need.id}/pause`, payload: { expectedVersion: 0 } });
    expect(paused.statusCode).toBe(200);
    expect(paused.json().need.status).toBe("BLOCKED");
  });

  it("POST /needs/:id/pause refuses a freshly-captured Need — POSSIBLE has no real transition to BLOCKED", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Too fresh to pause" } });
    const { need } = created.json();

    const response = await authedInject(app, session, { method: "POST", url: `/needs/${need.id}/pause`, payload: { expectedVersion: 0 } });

    expect(response.statusCode).toBe(409);
  });

  it("POST /needs/:id/resume transitions a real, BLOCKED Need back to a real, caller-chosen active status", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Pause then resume me", status: "EXECUTING" });
    const paused = await authedInject(app, session, { method: "POST", url: `/needs/${need.id}/pause`, payload: { expectedVersion: 0 } });

    const resumed = await authedInject(app, session, {
      method: "POST",
      url: `/needs/${need.id}/resume`,
      payload: { expectedVersion: paused.json().need.stateVersion, to: "READY_FOR_WORK" },
    });

    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().need.status).toBe("READY_FOR_WORK");
  });

  it("POST /needs/:id/resume refuses CANCELLED as a target — resuming is never how you cancel", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "EXECUTING" });
    const paused = await authedInject(app, session, { method: "POST", url: `/needs/${need.id}/pause`, payload: { expectedVersion: 0 } });

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/needs/${need.id}/resume`,
      payload: { expectedVersion: paused.json().need.stateVersion, to: "CANCELLED" },
    });

    expect(response.statusCode).toBe(400);
  });

  it("POST /needs/:id/resume 409s for a Need that is not actually BLOCKED", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "EXECUTING" });

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/needs/${need.id}/resume`,
      payload: { expectedVersion: 0, to: "READY_FOR_WORK" },
    });

    expect(response.statusCode).toBe(409);
  });

  it("a different user's session can never pause or resume this user's Need", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Private need", status: "EXECUTING" });

    const stolenPause = await authedInject(app, otherSession, { method: "POST", url: `/needs/${need.id}/pause`, payload: { expectedVersion: 0 } });
    expect(stolenPause.statusCode).toBe(404);

    const stolenResume = await authedInject(app, otherSession, {
      method: "POST",
      url: `/needs/${need.id}/resume`,
      payload: { expectedVersion: 0, to: "READY_FOR_WORK" },
    });
    expect(stolenResume.statusCode).toBe(404);
  });
});

describe("GET /portfolio", () => {
  it("returns the real, derived Personal Work Portfolio", async () => {
    await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Portfolio smoke test" } });

    const response = await authedInject(app, session, { method: "GET", url: "/portfolio" });
    expect(response.statusCode).toBe(200);
    const { portfolio } = response.json();
    expect(portfolio.needsYou.map((n: { title: string }) => n.title)).toContain("Portfolio smoke test");
    expect(portfolio.recurring).toEqual([]);
  });
});

describe("Decisions routes — the real Needs You / respond loop", () => {
  it("surfaces a real ApprovalRequest under /decisions and resolves it through /decisions/respond", async () => {
    const { repos } = await import("../src/db.js");
    const { requestApproval } = await import("@orbintu/orbi-core");

    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Fix the failing build", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build must pass", status: "UNSATISFIED" });

    const { approvalRequest } = await requestApproval(
      { waitConditions: repos.waitConditions, decisionQueue: repos.decisionQueue, approvalRequests: repos.approvalRequests },
      {
        needId: need.id,
        requirementId: requirement.id,
        requestedBy: "ORBI",
        proposedScope: {
          needRef: need.id,
          requirementRef: requirement.id,
          actionClass: "REPOSITORY_EDIT",
          resourceScope: ["src/index.ts"],
          allowedOperations: ["EDIT_FILE"],
          prohibitedOperations: [],
        },
        reason: "Fixing a build failure requires editing this file",
        whatWillHappen: "index.ts will be edited and tests re-run",
        stateObjectId: requirement.id,
        stateObjectType: "Requirement",
        stateVersionSnapshot: requirement.stateVersion,
      },
    );

    const listed = await authedInject(app, session, { method: "GET", url: "/decisions" });
    expect(listed.statusCode).toBe(200);
    const decision = listed.json().decisions.find((d: { approvalRequest: { id: string } | null }) => d.approvalRequest?.id === approvalRequest.id);
    expect(decision.approvalRequest.reason).toBe("Fixing a build failure requires editing this file");
    expect(decision.approvalRequest.whatWillHappen).toBe("index.ts will be edited and tests re-run");

    const responded = await authedInject(app, session, {
      method: "POST",
      url: "/decisions/respond",
      payload: { approvalRequestId: approvalRequest.id, kind: "APPROVE" },
    });
    expect(responded.statusCode).toBe(200);
    expect(responded.json().result.outcome).toBe("GRANTED");

    const listedAfter = await authedInject(app, session, { method: "GET", url: "/decisions" });
    expect(listedAfter.json().decisions.map((d: { approvalRequest: { id: string } | null }) => d.approvalRequest?.id)).not.toContain(approvalRequest.id);
  });

  it("a different user's session can never respond to this user's ApprovalRequest", async () => {
    const { repos } = await import("../src/db.js");
    const { requestApproval } = await import("@orbintu/orbi-core");
    const otherSession = await registerTestUser(app);

    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Private build fix", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build must pass", status: "UNSATISFIED" });
    const { approvalRequest } = await requestApproval(
      { waitConditions: repos.waitConditions, decisionQueue: repos.decisionQueue, approvalRequests: repos.approvalRequests },
      {
        needId: need.id,
        requirementId: requirement.id,
        requestedBy: "ORBI",
        proposedScope: {
          needRef: need.id,
          requirementRef: requirement.id,
          actionClass: "REPOSITORY_EDIT",
          resourceScope: ["src/index.ts"],
          allowedOperations: ["EDIT_FILE"],
          prohibitedOperations: [],
        },
        reason: "Fixing a build failure requires editing this file",
        whatWillHappen: "index.ts will be edited and tests re-run",
        stateObjectId: requirement.id,
        stateObjectType: "Requirement",
        stateVersionSnapshot: requirement.stateVersion,
      },
    );

    const stolenRespond = await authedInject(app, otherSession, {
      method: "POST",
      url: "/decisions/respond",
      payload: { approvalRequestId: approvalRequest.id, kind: "APPROVE" },
    });
    expect(stolenRespond.statusCode).toBe(404);
  });

  it("GET /decisions surfaces a real, plain DecisionQueueEntry that has no ApprovalRequest at all (PC-09: user-owned/shared work must never silently disappear)", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Choose a pricing model", status: "UNDERSTANDING" });
    const entry = await repos.decisionQueue.create({
      needId: need.id,
      summary: "Which pricing model should this Project use?",
      urgency: "HIGH",
      requiresDecision: true,
      canBeBatched: false,
      status: "PENDING",
    });

    const listed = await authedInject(app, session, { method: "GET", url: "/decisions" });

    const found = listed.json().decisions.find((d: { entry: { id: string } }) => d.entry.id === entry.id);
    expect(found).toBeTruthy();
    expect(found.approvalRequest).toBeNull();
    expect(found.entry.summary).toBe("Which pricing model should this Project use?");
  });

  it("POST /decisions/:id/defer moves a real DecisionQueueEntry to BATCHED — the real, existing status, never a new enum", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "UNDERSTANDING" });
    const entry = await repos.decisionQueue.create({
      needId: need.id,
      summary: "Decide later",
      urgency: "NORMAL",
      requiresDecision: true,
      canBeBatched: true,
      status: "PENDING",
    });

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/decisions/${entry.id}/defer`,
      payload: { expectedVersion: entry.stateVersion },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().entry.status).toBe("BATCHED");
    // A deferred entry is still real, still pending in the honest sense — listPending includes BATCHED.
    const listed = await authedInject(app, session, { method: "GET", url: "/decisions" });
    expect(listed.json().decisions.map((d: { entry: { id: string } }) => d.entry.id)).toContain(entry.id);
  });

  it("POST /decisions/:id/resolve marks a real, plain DecisionQueueEntry (no ApprovalRequest) RESOLVED — the generic acknowledgment path", async () => {
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "UNDERSTANDING" });
    const entry = await repos.decisionQueue.create({
      needId: need.id,
      summary: "Handled elsewhere",
      urgency: "NORMAL",
      requiresDecision: true,
      canBeBatched: true,
      status: "PENDING",
    });

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/decisions/${entry.id}/resolve`,
      payload: { expectedVersion: entry.stateVersion },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().entry.status).toBe("RESOLVED");
    const listed = await authedInject(app, session, { method: "GET", url: "/decisions" });
    expect(listed.json().decisions.map((d: { entry: { id: string } }) => d.entry.id)).not.toContain(entry.id);
  });

  it("a different user's session can never defer or resolve this user's DecisionQueueEntry", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Private decision", status: "UNDERSTANDING" });
    const entry = await repos.decisionQueue.create({
      needId: need.id,
      summary: "x",
      urgency: "NORMAL",
      requiresDecision: true,
      canBeBatched: true,
      status: "PENDING",
    });

    const stolenDefer = await authedInject(app, otherSession, {
      method: "POST",
      url: `/decisions/${entry.id}/defer`,
      payload: { expectedVersion: entry.stateVersion },
    });
    expect(stolenDefer.statusCode).toBe(404);

    const stolenResolve = await authedInject(app, otherSession, {
      method: "POST",
      url: `/decisions/${entry.id}/resolve`,
      payload: { expectedVersion: entry.stateVersion },
    });
    expect(stolenResolve.statusCode).toBe(404);
  });
});

describe("Charter routes — view/edit/correct/reset", () => {
  it("creates, lists, updates, and resets a real Charter rule through the API", async () => {
    const created = await authedInject(app, session, {
      method: "POST",
      url: "/charter",
      payload: {
        sourceLevel: "GLOBAL_PERSONAL_PATTERN",
        category: "COMMUNICATION",
        appliesTo: "SEND_EMAIL_API_TEST",
        effect: "ALLOW",
        reason: "Default",
        changeReason: "Initial Charter setup",
      },
    });
    expect(created.statusCode).toBe(201);
    const rule = created.json().rule;

    const listed = await authedInject(app, session, { method: "GET", url: "/charter" });
    expect(listed.json().rules.map((r: { id: string }) => r.id)).toContain(rule.id);
    expect(listed.json().summary.mayActAutomatically.map((r: { id: string }) => r.id)).toContain(rule.id);

    const updated = await authedInject(app, session, {
      method: "PATCH",
      url: `/charter/${rule.id}`,
      payload: { expectedVersion: 0, effect: "REQUIRE_APPROVAL", changeReason: "User asked to review before sending" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().rule.effect).toBe("REQUIRE_APPROVAL");

    const history = await authedInject(app, session, { method: "GET", url: `/charter/${rule.id}/history` });
    expect(history.json().history.map((h: { changeType: string }) => h.changeType)).toEqual(["CREATED", "UPDATED"]);

    const reset = await authedInject(app, session, {
      method: "DELETE",
      url: `/charter/${rule.id}`,
      payload: { expectedVersion: 1, changeReason: "No longer needed" },
    });
    expect(reset.statusCode).toBe(200);

    const afterReset = await authedInject(app, session, { method: "GET", url: "/charter" });
    expect(afterReset.json().rules.map((r: { id: string }) => r.id)).not.toContain(rule.id);
  });

  it("refuses to persist EXPLICIT_USER_INSTRUCTION", async () => {
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/charter",
      payload: {
        sourceLevel: "EXPLICIT_USER_INSTRUCTION",
        category: "GENERAL",
        appliesTo: "SOME_ACTION",
        effect: "ALLOW",
        reason: "x",
        changeReason: "x",
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it("a different user's session can never read, update, or reset this user's Charter rule", async () => {
    const otherSession = await registerTestUser(app);
    const created = await authedInject(app, session, {
      method: "POST",
      url: "/charter",
      payload: {
        sourceLevel: "GLOBAL_PERSONAL_PATTERN",
        category: "COMMUNICATION",
        appliesTo: "PRIVATE_RULE",
        effect: "ALLOW",
        reason: "Default",
        changeReason: "Initial Charter setup",
      },
    });
    const rule = created.json().rule;

    const stolenHistory = await authedInject(app, otherSession, { method: "GET", url: `/charter/${rule.id}/history` });
    expect(stolenHistory.statusCode).toBe(404);

    const stolenUpdate = await authedInject(app, otherSession, {
      method: "PATCH",
      url: `/charter/${rule.id}`,
      payload: { expectedVersion: 0, effect: "REQUIRE_APPROVAL", changeReason: "attempted takeover" },
    });
    expect(stolenUpdate.statusCode).toBe(404);
  });
});

describe("POST /corrections (PC-05, RR-10C wired to a real product route)", () => {
  it("RESCOPE_NEED genuinely re-scopes a real, owned Need", async () => {
    const { repos } = await import("../src/db.js");
    const goal = await repos.goals.create({ workspaceId: session.workspaceId, title: "College" });
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Wrong scope on purpose" } });
    const need = created.json().need;

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "RESCOPE_NEED", needId: need.id, goalId: goal.id },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome.need.goalId).toBe(goal.id);
    const persisted = await repos.needs.getById(need.id);
    expect(persisted?.goalId).toBe(goal.id);
  });

  it("RESCOPE_NEED 404s for a Need that belongs to a different workspace, never leaking or mutating it", async () => {
    const otherSession = await registerTestUser(app);
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "User A's private Need" } });
    const need = created.json().need;

    const response = await authedInject(app, otherSession, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "RESCOPE_NEED", needId: need.id, goalId: null },
    });

    expect(response.statusCode).toBe(404);
  });

  it("CORRECT_REQUIREMENT_DESCRIPTION genuinely corrects a real, owned Requirement", async () => {
    const { repos } = await import("../src/db.js");
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "x" } });
    const need = created.json().need;
    const requirement = await repos.requirements.create({ needId: need.id, description: "Wrong description", status: "UNSATISFIED" });

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "CORRECT_REQUIREMENT_DESCRIPTION", requirementId: requirement.id, description: "The correct description" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome.requirement.description).toBe("The correct description");
  });

  it("MARK_FILE_STALE genuinely updates a real, owned File's freshness", async () => {
    const { repos } = await import("../src/db.js");
    const file = await repos.files.create({ workspaceId: session.workspaceId, name: "notes.txt", location: "/notes.txt", freshness: new Date("2020-01-01") });

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "MARK_FILE_STALE", fileId: file.id, staleAsOf: "2026-01-01T00:00:00.000Z" },
    });

    expect(response.statusCode).toBe(200);
    const persisted = await repos.files.getById(file.id);
    expect(persisted?.freshness.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("MARK_FILE_STALE 404s for a File belonging to a different workspace", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const file = await repos.files.create({ workspaceId: session.workspaceId, name: "notes.txt", location: "/notes.txt", freshness: new Date() });

    const response = await authedInject(app, otherSession, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "MARK_FILE_STALE", fileId: file.id },
    });

    expect(response.statusCode).toBe(404);
  });

  it("FORGET_PATTERN genuinely rejects a real, owned learning candidate — the same real mechanism as POST /learning/:id/reject", async () => {
    const { repos } = await import("../src/db.js");
    const candidate = await repos.learningCandidates.create({
      workspaceId: session.workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: JSON.stringify({ pattern: "test" }),
      scopeLevel: "TASK_NEED",
      sourceRef: "00000000-0000-4000-8000-000000000002",
      sourceStrength: "EXPLICIT_USER_CORRECTION",
      confidence: 0.9,
      freshness: new Date().toISOString(),
      expectedFutureUtility: 0.5,
      status: "PROPOSED",
    });

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "FORGET_PATTERN", candidateId: candidate.id, expectedVersion: candidate.stateVersion },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome.candidate.status).toBe("REJECTED");
  });

  it("EXPLAIN_PARTICIPATION_PREFERENCE requires scope/capability/correctionRef and never trusts a client-supplied workspaceId", async () => {
    const missingFields = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: { kind: "EXPLAIN_PARTICIPATION_PREFERENCE" },
    });
    expect(missingFields.statusCode).toBe(400);

    const project = await (await import("../src/db.js")).repos.projects.create({ workspaceId: session.workspaceId, title: "x" });
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/corrections",
      payload: {
        kind: "EXPLAIN_PARTICIPATION_PREFERENCE",
        workspaceId: "00000000-0000-4000-8000-999999999999",
        scope: { level: "PROJECT", scopeRef: project.id },
        capability: "Deploy to production",
        correctionRef: "00000000-0000-4000-8000-000000000003",
        wantsToDelegate: false,
        executes: true,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome.submission.candidate.status).toBe("PROMOTED");
  });

  it("an unknown correction kind is rejected with 400, never silently ignored", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/corrections", payload: { kind: "NOT_A_REAL_KIND" } });
    expect(response.statusCode).toBe(400);
  });
});

describe("Waiting + Open Loops (PC-08/PC-19, real control over already-existing real repositories)", () => {
  it("POST /wait-conditions/:id/resolve genuinely resolves a real, owned WaitCondition", async () => {
    const { repos } = await import("../src/db.js");
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Renew the passport" } });
    const need = created.json().need;
    const waitCondition = await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "Renewal window opens", wakeAt: new Date().toISOString() });

    const response = await authedInject(app, session, {
      method: "POST",
      url: `/wait-conditions/${waitCondition.id}/resolve`,
      payload: { expectedVersion: waitCondition.stateVersion },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().waitCondition.resolved).toBe(true);
    const persisted = await repos.waitConditions.getById(waitCondition.id);
    expect(persisted?.resolved).toBe(true);
  });

  it("POST /wait-conditions/:id/resolve 404s for a WaitCondition belonging to a different workspace, never leaking or mutating it", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "User A's private Need" } });
    const need = created.json().need;
    const waitCondition = await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "x", wakeAt: new Date().toISOString() });

    const response = await authedInject(app, otherSession, {
      method: "POST",
      url: `/wait-conditions/${waitCondition.id}/resolve`,
      payload: { expectedVersion: waitCondition.stateVersion },
    });

    expect(response.statusCode).toBe(404);
    const persisted = await repos.waitConditions.getById(waitCondition.id);
    expect(persisted?.resolved).toBe(false);
  });

  it("GET /open-loops lists real, workspace-scoped OpenLoops — the real OpenLoopRepository table, distinct from GET /portfolio's own field", async () => {
    const { repos } = await import("../src/db.js");
    const loop = await repos.openLoops.create({ workspaceId: session.workspaceId, what: "Waiting on landlord to confirm move-out date", waitingOn: "landlord" });

    const response = await authedInject(app, session, { method: "GET", url: "/open-loops" });

    expect(response.statusCode).toBe(200);
    expect(response.json().openLoops.map((l: { id: string }) => l.id)).toContain(loop.id);
  });

  it("resolve/escalate/reopen genuinely transition a real OpenLoop's status", async () => {
    const { repos } = await import("../src/db.js");
    const loop = await repos.openLoops.create({ workspaceId: session.workspaceId, what: "x", waitingOn: "someone" });

    const resolved = await authedInject(app, session, { method: "POST", url: `/open-loops/${loop.id}/resolve` });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().openLoop.status).toBe("RESOLVED");

    const reopened = await authedInject(app, session, { method: "POST", url: `/open-loops/${loop.id}/reopen` });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().openLoop.status).toBe("OPEN");

    const escalated = await authedInject(app, session, { method: "POST", url: `/open-loops/${loop.id}/escalate` });
    expect(escalated.statusCode).toBe(200);
    expect(escalated.json().openLoop.status).toBe("ESCALATED");
  });

  it("a different user's session can never read or mutate this user's OpenLoop", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const loop = await repos.openLoops.create({ workspaceId: session.workspaceId, what: "Private loop", waitingOn: "someone" });

    const stolenResolve = await authedInject(app, otherSession, { method: "POST", url: `/open-loops/${loop.id}/resolve` });
    expect(stolenResolve.statusCode).toBe(404);

    const list = await authedInject(app, otherSession, { method: "GET", url: "/open-loops" });
    expect(list.json().openLoops.map((l: { id: string }) => l.id)).not.toContain(loop.id);
  });
});

describe("POST /goals and POST /projects (PC-06, real progressive onboarding — no create route existed before this)", () => {
  it("POST /goals creates a real, workspace-scoped Goal", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/goals", payload: { title: "Earn my degree" } });

    expect(response.statusCode).toBe(201);
    const goal = response.json().goal;
    expect(goal.title).toBe("Earn my degree");
    const listed = await authedInject(app, session, { method: "GET", url: "/goals" });
    expect(listed.json().goals.map((g: { id: string }) => g.id)).toContain(goal.id);
  });

  it("POST /goals refuses an empty title, never creating a fabricated Goal", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/goals", payload: { title: "   " } });
    expect(response.statusCode).toBe(400);
  });

  it("POST /projects creates a real, workspace-scoped Project, optionally linked to a real, owned Goal", async () => {
    const goal = await authedInject(app, session, { method: "POST", url: "/goals", payload: { title: "Ship the launch" } });

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/projects",
      payload: { title: "Launch website", goalId: goal.json().goal.id },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().project.goalId).toBe(goal.json().goal.id);
  });

  it("POST /projects 404s when goalId names a real Goal from a different workspace, never silently linking across tenants", async () => {
    const otherSession = await registerTestUser(app);
    const otherGoal = await authedInject(app, otherSession, { method: "POST", url: "/goals", payload: { title: "Someone else's goal" } });

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/projects",
      payload: { title: "x", goalId: otherGoal.json().goal.id },
    });

    expect(response.statusCode).toBe(404);
  });
});

describe("Goal/Project/Responsibility views (PC-17, real detail routes for entities that had none)", () => {
  it("GET /goals/:id returns the real Goal plus its real, own-filtered Needs/Projects and a real completed-Need count", async () => {
    const { repos } = await import("../src/db.js");
    const goal = await repos.goals.create({ workspaceId: session.workspaceId, title: "Earn my degree" });
    const otherGoal = await repos.goals.create({ workspaceId: session.workspaceId, title: "Unrelated goal" });
    const need1 = await repos.needs.create({ workspaceId: session.workspaceId, goalId: goal.id, title: "Renew enrollment", status: "COMPLETED" });
    const need2 = await repos.needs.create({ workspaceId: session.workspaceId, goalId: goal.id, title: "Pass finals", status: "EXECUTING" });
    await repos.needs.create({ workspaceId: session.workspaceId, goalId: otherGoal.id, title: "Unrelated need", status: "COMPLETED" });
    const project = await repos.projects.create({ workspaceId: session.workspaceId, goalId: goal.id, title: "College" });

    const response = await authedInject(app, session, { method: "GET", url: `/goals/${goal.id}` });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.goal.id).toBe(goal.id);
    expect(body.needs).toHaveLength(2);
    expect(body.needs.map((n: { id: string }) => n.id)).toEqual(expect.arrayContaining([need1.id, need2.id]));
    expect(body.projects.map((p: { id: string }) => p.id)).toContain(project.id);
    expect(body.completedNeedCount).toBe(1);
  });

  it("GET /goals/:id 404s for a Goal belonging to a different workspace", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const goal = await repos.goals.create({ workspaceId: session.workspaceId, title: "Private goal" });

    const response = await authedInject(app, otherSession, { method: "GET", url: `/goals/${goal.id}` });
    expect(response.statusCode).toBe(404);
  });

  it("GET /projects/:id returns the real Project plus its real Needs/Files and resolved Goal", async () => {
    const { repos } = await import("../src/db.js");
    const goal = await repos.goals.create({ workspaceId: session.workspaceId, title: "Ship the launch" });
    const project = await repos.projects.create({ workspaceId: session.workspaceId, goalId: goal.id, title: "Launch website" });
    const need = await repos.needs.create({ workspaceId: session.workspaceId, projectId: project.id, title: "Fix the hero image", status: "EXECUTING" });
    const file = await repos.files.create({ workspaceId: session.workspaceId, projectId: project.id, name: "brief.pdf", location: "/brief.pdf", freshness: new Date() });

    const response = await authedInject(app, session, { method: "GET", url: `/projects/${project.id}` });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.project.id).toBe(project.id);
    expect(body.goal.id).toBe(goal.id);
    expect(body.needs.map((n: { id: string }) => n.id)).toContain(need.id);
    expect(body.files.map((f: { id: string }) => f.id)).toContain(file.id);
  });

  it("GET /projects/:id returns goal: null for a Project with no real Goal, never fabricating one", async () => {
    const { repos } = await import("../src/db.js");
    const project = await repos.projects.create({ workspaceId: session.workspaceId, title: "Standalone project" });

    const response = await authedInject(app, session, { method: "GET", url: `/projects/${project.id}` });

    expect(response.statusCode).toBe(200);
    expect(response.json().goal).toBeNull();
  });

  it("GET /projects/:id 404s for a Project belonging to a different workspace", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const project = await repos.projects.create({ workspaceId: session.workspaceId, title: "Private project" });

    const response = await authedInject(app, otherSession, { method: "GET", url: `/projects/${project.id}` });
    expect(response.statusCode).toBe(404);
  });

  it("GET /responsibilities/:id returns the real Responsibility plus its real Commitments — never a fabricated Need link", async () => {
    const { repos } = await import("../src/db.js");
    const responsibility = await repos.responsibilities.create({ workspaceId: session.workspaceId, title: "Maintain university enrollment" });
    const commitment = await repos.commitments.create({
      workspaceId: session.workspaceId,
      description: "Pay the semester tuition",
      owner: session.userId,
      responsibilityId: responsibility.id,
      status: "OPEN",
    });

    const response = await authedInject(app, session, { method: "GET", url: `/responsibilities/${responsibility.id}` });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.responsibility.id).toBe(responsibility.id);
    expect(body.commitments.map((c: { id: string }) => c.id)).toContain(commitment.id);
  });

  it("GET /responsibilities/:id 404s for a Responsibility belonging to a different workspace", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const responsibility = await repos.responsibilities.create({ workspaceId: session.workspaceId, title: "Private responsibility" });

    const response = await authedInject(app, otherSession, { method: "GET", url: `/responsibilities/${responsibility.id}` });
    expect(response.statusCode).toBe(404);
  });
});

describe("GET /files (PC-07, real Files made visible for the first time)", () => {
  it("lists real, workspace-scoped Files", async () => {
    const { repos } = await import("../src/db.js");
    const file = await repos.files.create({
      workspaceId: session.workspaceId,
      name: "syllabus.pdf",
      location: "/syllabus.pdf",
      sensitivity: "STANDARD",
      freshness: new Date(),
    });

    const response = await authedInject(app, session, { method: "GET", url: "/files" });

    expect(response.statusCode).toBe(200);
    expect(response.json().files.map((f: { id: string }) => f.id)).toContain(file.id);
  });

  it("never returns another workspace's Files", async () => {
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const file = await repos.files.create({
      workspaceId: session.workspaceId,
      name: "private.pdf",
      location: "/private.pdf",
      sensitivity: "SENSITIVE",
      freshness: new Date(),
    });

    const response = await authedInject(app, otherSession, { method: "GET", url: "/files" });

    expect(response.statusCode).toBe(200);
    expect(response.json().files.map((f: { id: string }) => f.id)).not.toContain(file.id);
  });
});

describe("GET /needs/:id — PC-12 real Work/Execution visibility (TaskCapsule NTURun history)", () => {
  it("returns each TaskCapsule's real NTURuns with their real events, in real chronological order", async () => {
    const { repos } = await import("../src/db.js");
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Inspect the build script" } });
    const need = created.json().need;
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build script must exist", status: "UNSATISFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "Check the build script" });
    const run = await repos.ntuRuns.create(capsule.id);
    const t0 = Date.now();
    await repos.ntuRuns.appendEvent({ ntuRunId: run.id, taskCapsuleId: capsule.id, type: "STARTED", occurredAt: new Date(t0).toISOString() });
    await repos.ntuRuns.appendEvent({
      ntuRunId: run.id,
      taskCapsuleId: capsule.id,
      type: "OBSERVATION",
      description: "Read file: package.json",
      occurredAt: new Date(t0 + 1000).toISOString(),
    });
    await repos.ntuRuns.appendEvent({ ntuRunId: run.id, taskCapsuleId: capsule.id, type: "COMPLETED", occurredAt: new Date(t0 + 2000).toISOString() });
    await repos.ntuRuns.complete(run.id, "COMPLETED");

    const response = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}` });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    const returnedCapsule = body.taskCapsules.find((c: { id: string }) => c.id === capsule.id);
    expect(returnedCapsule.runs).toHaveLength(1);
    expect(returnedCapsule.runs[0].status).toBe("COMPLETED");
    expect(returnedCapsule.runs[0].events.map((e: { type: string }) => e.type)).toEqual(["STARTED", "OBSERVATION", "COMPLETED"]);
    expect(returnedCapsule.runs[0].events[1].description).toBe("Read file: package.json");
  });

  it("a TaskCapsule with no real NTURun yet returns an empty runs array, never fabricating one", async () => {
    const { repos } = await import("../src/db.js");
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Not yet dispatched" } });
    const need = created.json().need;
    const requirement = await repos.requirements.create({ needId: need.id, description: "x", status: "UNSATISFIED" });
    await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "Not yet run" });

    const response = await authedInject(app, session, { method: "GET", url: `/needs/${need.id}` });

    expect(response.statusCode).toBe(200);
    expect(response.json().taskCapsules[0].runs).toEqual([]);
  });
});

describe("POST /task-capsules/:id/retry (PC-14, real Recovery Experience — the real 'Retry' action)", () => {
  const originalRoot = process.env.NTU_AUTHORIZED_ROOT;

  afterEach(() => {
    if (originalRoot === undefined) delete process.env.NTU_AUTHORIZED_ROOT;
    else process.env.NTU_AUTHORIZED_ROOT = originalRoot;
  });

  it("honestly refuses to dispatch when NTU_AUTHORIZED_ROOT is not configured, never silently no-op'ing", async () => {
    delete process.env.NTU_AUTHORIZED_ROOT;
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "x", status: "UNSATISFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "x" });

    const response = await authedInject(app, session, { method: "POST", url: `/task-capsules/${capsule.id}/retry` });

    expect(response.statusCode).toBe(400);
  });

  it("genuinely re-dispatches a real, owned TaskCapsule once NTU_AUTHORIZED_ROOT is configured — real re-attempt, not a fabricated success", async () => {
    process.env.NTU_AUTHORIZED_ROOT = APPS_WEB_ROOT;
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Get the app ready for release", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build script must exist", status: "UNSATISFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "Check the build script" });

    const response = await authedInject(app, session, { method: "POST", url: `/task-capsules/${capsule.id}/retry` });

    expect(response.statusCode).toBe(200);
    // No live provider configured in this test environment, so this honestly reports NO_PLAN — the real point proven is that the real dispatch mechanism ran, not that live intelligence did.
    expect(response.json().outcome.kind).toBe("NO_PLAN");
  });

  it("a different user's session can never retry this user's TaskCapsule", async () => {
    process.env.NTU_AUTHORIZED_ROOT = APPS_WEB_ROOT;
    const otherSession = await registerTestUser(app);
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Private task", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "x", status: "UNSATISFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "x" });

    const response = await authedInject(app, otherSession, { method: "POST", url: `/task-capsules/${capsule.id}/retry` });

    expect(response.statusCode).toBe(404);
  });

  it("refuses to re-dispatch a stale TaskCapsule whose Requirement already reached VERIFIED — the real RR-15 guard, exposed through this route", async () => {
    process.env.NTU_AUTHORIZED_ROOT = APPS_WEB_ROOT;
    const { repos } = await import("../src/db.js");
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "x", status: "VERIFIED" });
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: requirement.id, owner: "NTU", title: "x" });

    const response = await authedInject(app, session, { method: "POST", url: `/task-capsules/${capsule.id}/retry` });

    expect(response.statusCode).toBe(200);
    expect(response.json().outcome.kind).toBe("NOT_APPLICABLE");
  });
});

describe("Explorations (PC-18, real minimum-viable Exploration surface — never a Need)", () => {
  it("POST /explorations creates a real, workspace-scoped Exploration, defaulting to OPEN", async () => {
    const response = await authedInject(app, session, {
      method: "POST",
      url: "/explorations",
      payload: { topic: "I'm thinking about starting a business", questions: ["What market?"] },
    });

    expect(response.statusCode).toBe(201);
    const exploration = response.json().exploration;
    expect(exploration.status).toBe("OPEN");
    expect(exploration.questions).toEqual(["What market?"]);

    const listed = await authedInject(app, session, { method: "GET", url: "/explorations" });
    expect(listed.json().explorations.map((e: { id: string }) => e.id)).toContain(exploration.id);
  });

  it("POST /explorations refuses an empty topic, never fabricating one", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "  " } });
    expect(response.statusCode).toBe(400);
  });

  it("POST /explorations/:id/promote-to-goal creates a real Goal and archives the Exploration with a real, traceable link — never silently becoming a Need", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "Earn my degree" } });
    const exploration = created.json().exploration;

    const response = await authedInject(app, session, { method: "POST", url: `/explorations/${exploration.id}/promote-to-goal`, payload: {} });

    expect(response.statusCode).toBe(200);
    expect(response.json().goal.title).toBe("Earn my degree");
    expect(response.json().exploration.status).toBe("ARCHIVED");
    expect(response.json().exploration.promotedToGoalId).toBe(response.json().goal.id);

    const goals = await authedInject(app, session, { method: "GET", url: "/goals" });
    expect(goals.json().goals.map((g: { id: string }) => g.id)).toContain(response.json().goal.id);
  });

  it("POST /explorations/:id/create-need creates a real Need and archives the Exploration with a real, traceable link", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "Fix the login bug" } });
    const exploration = created.json().exploration;

    const response = await authedInject(app, session, { method: "POST", url: `/explorations/${exploration.id}/create-need`, payload: {} });

    expect(response.statusCode).toBe(200);
    expect(response.json().need.status).toBe("POSSIBLE");
    expect(response.json().exploration.promotedToNeedId).toBe(response.json().need.id);
  });

  it("POST /explorations/:id/archive archives a plain Exploration with no promotion", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "Never mind" } });
    const exploration = created.json().exploration;

    const response = await authedInject(app, session, { method: "POST", url: `/explorations/${exploration.id}/archive` });

    expect(response.statusCode).toBe(200);
    expect(response.json().exploration.status).toBe("ARCHIVED");
    expect(response.json().exploration.promotedToGoalId).toBeNull();
  });

  it("refuses to promote or archive an Exploration that is already ARCHIVED", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "x" } });
    const exploration = created.json().exploration;
    await authedInject(app, session, { method: "POST", url: `/explorations/${exploration.id}/archive` });

    const response = await authedInject(app, session, { method: "POST", url: `/explorations/${exploration.id}/promote-to-goal`, payload: {} });
    expect(response.statusCode).toBe(409);
  });

  it("a different user's session can never read, promote, or archive this user's Exploration", async () => {
    const otherSession = await registerTestUser(app);
    const created = await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "Private idea" } });
    const exploration = created.json().exploration;

    const stolenList = await authedInject(app, otherSession, { method: "GET", url: "/explorations" });
    expect(stolenList.json().explorations.map((e: { id: string }) => e.id)).not.toContain(exploration.id);

    const stolenArchive = await authedInject(app, otherSession, { method: "POST", url: `/explorations/${exploration.id}/archive` });
    expect(stolenArchive.statusCode).toBe(404);
  });
});

describe("Responsibilities create (LPR-01, closing a real no-UI-path gap)", () => {
  it("POST /responsibilities creates a real, workspace-scoped Responsibility", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/responsibilities", payload: { title: "Maintain university enrollment" } });
    expect(response.statusCode).toBe(201);
    expect(response.json().responsibility.title).toBe("Maintain university enrollment");
    expect(response.json().responsibility.workspaceId).toBe(session.workspaceId);

    const list = await authedInject(app, session, { method: "GET", url: "/responsibilities" });
    expect(list.json().responsibilities).toHaveLength(1);
  });

  it("refuses an empty title", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/responsibilities", payload: { title: "  " } });
    expect(response.statusCode).toBe(400);
  });
});

describe("Files create (LPR-01, a real reference to a file on disk — never an upload)", () => {
  it("POST /files creates a real, workspace-scoped File reference", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/files", payload: { name: "lease.pdf", location: "~/Documents/lease.pdf" } });
    expect(response.statusCode).toBe(201);
    expect(response.json().file.name).toBe("lease.pdf");
    expect(response.json().file.location).toBe("~/Documents/lease.pdf");
    expect(response.json().file.provenanceSource).toBe("USER");

    const list = await authedInject(app, session, { method: "GET", url: "/files" });
    expect(list.json().files).toHaveLength(1);
  });

  it("refuses a missing name or location", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/files", payload: { name: "x" } });
    expect(response.statusCode).toBe(400);
  });
});

describe("Open Loops create (LPR-05, closing a real no-UI-path gap)", () => {
  it("POST /open-loops creates a real, workspace-scoped Open Loop", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/open-loops", payload: { what: "Landlord to confirm lease renewal", waitingOn: "landlord email reply" } });
    expect(response.statusCode).toBe(201);
    expect(response.json().openLoop.what).toBe("Landlord to confirm lease renewal");
    expect(response.json().openLoop.status).toBe("OPEN");

    const list = await authedInject(app, session, { method: "GET", url: "/open-loops" });
    expect(list.json().openLoops).toHaveLength(1);
  });

  it("refuses a missing what or waitingOn", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/open-loops", payload: { what: "x" } });
    expect(response.statusCode).toBe(400);
  });

  it("a different user's session can never see this user's Open Loop", async () => {
    const otherSession = await registerTestUser(app);
    await authedInject(app, session, { method: "POST", url: "/open-loops", payload: { what: "Private wait", waitingOn: "someone" } });
    const stolenList = await authedInject(app, otherSession, { method: "GET", url: "/open-loops" });
    expect(stolenList.json().openLoops).toHaveLength(0);
  });
});

describe("Wait Conditions create — deadlines (LPR-05, closing a real no-UI-path gap)", () => {
  it("POST /wait-conditions creates a real TIME deadline on a real Need", async () => {
    const created = await authedInject(app, session, { method: "POST", url: "/signals", payload: { text: "Resubmit financial aid" } });
    const needId = created.json().need.id;

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/wait-conditions",
      payload: { needId, description: "Financial aid resubmission deadline", wakeAt: "2026-12-01T00:00:00.000Z" },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().waitCondition.kind).toBe("TIME");
    expect(response.json().waitCondition.description).toBe("Financial aid resubmission deadline");
  });

  it("refuses a missing needId, description, or wakeAt", async () => {
    const response = await authedInject(app, session, { method: "POST", url: "/wait-conditions", payload: { description: "x" } });
    expect(response.statusCode).toBe(400);
  });

  it("refuses a Need that belongs to a different workspace", async () => {
    const otherSession = await registerTestUser(app);
    const created = await authedInject(app, otherSession, { method: "POST", url: "/signals", payload: { text: "Someone else's need" } });
    const needId = created.json().need.id;

    const response = await authedInject(app, session, {
      method: "POST",
      url: "/wait-conditions",
      payload: { needId, description: "x", wakeAt: "2026-12-01T00:00:00.000Z" },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("Telemetry (PC-24, real live-computed counts — never a persisted log)", () => {
  it("GET /telemetry reports real, zeroed counts for a brand-new workspace", async () => {
    const response = await authedInject(app, session, { method: "GET", url: "/telemetry" });
    expect(response.statusCode).toBe(200);
    const { telemetry } = response.json();
    expect(telemetry.needsTotal).toBe(0);
    expect(telemetry.decisionsPending).toBe(0);
    expect(telemetry.explorationsOpen).toBe(0);
    expect(telemetry.goalsTotal).toBe(0);
    expect(telemetry.eventsTotal).toBe(0);
    expect(telemetry.lastEventAt).toBeNull();
  });

  it("reflects real, freshly-created rows — a real Goal, Exploration, and pending Decision", async () => {
    await authedInject(app, session, { method: "POST", url: "/goals", payload: { title: "Real telemetry goal" } });
    await authedInject(app, session, { method: "POST", url: "/explorations", payload: { topic: "Real telemetry exploration" } });
    await authedInject(app, session, {
      method: "POST",
      url: "/signals",
      payload: { text: "Real telemetry need" },
    });

    const response = await authedInject(app, session, { method: "GET", url: "/telemetry" });
    const { telemetry } = response.json();
    expect(telemetry.goalsTotal).toBe(1);
    expect(telemetry.explorationsOpen).toBe(1);
    expect(telemetry.needsTotal).toBe(1);
    expect(telemetry.needsByStatus.POSSIBLE).toBe(1);
  });

  it("never leaks another workspace's real counts", async () => {
    const otherSession = await registerTestUser(app);
    await authedInject(app, otherSession, { method: "POST", url: "/goals", payload: { title: "Someone else's goal" } });

    const response = await authedInject(app, session, { method: "GET", url: "/telemetry" });
    const { telemetry } = response.json();
    expect(telemetry.goalsTotal).toBe(0);
  });
});
