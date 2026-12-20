import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { authedInject, registerTestUser, type TestSession } from "./auth-helpers.js";

/**
 * REAL-4 — the product API over the real app, sessions and CSRF. These prove
 * the doors are authenticated, workspace-scoped and honest; the product
 * semantics themselves are proven in packages/runtime (real4-product.test.ts).
 */
let app: FastifyInstance; let sql: postgres.Sql; let session: TestSession; let other: TestSession;
let repos: typeof import("../src/db.js")["repos"];
process.env.ORBINTU_RATE_LIMIT_MAX = "5000";

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  const db = await import("../src/db.js");
  sql = db.sql; repos = db.repos; app = await buildApp();
});
afterAll(async () => { await sql`TRUNCATE TABLE sessions, workspaces, users RESTART IDENTITY CASCADE`; await app.close(); await sql.end(); });
beforeEach(async () => { session = await registerTestUser(app); other = await registerTestUser(app); });
afterEach(async () => { await sql`TRUNCATE TABLE ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence, demand_atoms, requirements, needs, events RESTART IDENTITY CASCADE`; });

const get = (s: TestSession, url: string) => authedInject(app, s, { method: "GET", url });
const post = (s: TestSession, url: string, payload?: unknown) => authedInject(app, s, { method: "POST", url, payload: payload as never });

describe("product API (REAL-4)", () => {
  it("every product route requires a session", async () => {
    for (const url of ["/product/home", "/product/trust", "/product/how-orbi-works", "/product/activity", "/product/telemetry"]) expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/product/intake", payload: { text: "x" } })).statusCode).toBe(403); // no CSRF token either
  });

  it("a new user's Home is genuinely empty (no placeholder data) and says which intelligence is connected", async () => {
    const { home } = (await get(session, "/product/home")).json();
    expect(home).toMatchObject({ isEmpty: true, prompt: "What do you want to make happen?", needsYou: [], working: [], waiting: [], blocked: [], upcoming: [], recentOutcomes: [] });
    expect(home.emptyMessage).toMatch(/Start with an outcome/);
    expect(home.intelligence.mode).toBe("NONE"); expect(home.intelligence.label).toBe("Intelligence not connected");
  });

  it("the intake goes through the real Signal path: saved verbatim as a Signal, honest about what did and did not happen, no Need is invented without intelligence", async () => {
    const r = await post(session, "/product/intake", { text: "Get ORBINTU ready for five testers." });
    expect(r.statusCode).toBe(201);
    const { result } = r.json();
    expect(result).toMatchObject({ accepted: true }); expect(result.message).toMatch(/^Received/);
    const events = await repos.events.listByWorkspace(session.workspaceId);
    expect(events.map((e) => e.type)).toContain("USER_MESSAGE"); expect(events.map((e) => e.type)).not.toContain("USER_QUICK_CAPTURE");
    expect((await post(session, "/product/intake", { text: "  " })).statusCode).toBe(400);
    expect((await get(other, "/product/activity")).json().activity).toEqual([]); // another workspace sees none of it
  });

  it("Need / Project / Why are workspace-scoped: another user's ids are simply not found", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Mine", status: "EXECUTING" });
    const project = await repos.projects.create({ workspaceId: session.workspaceId, title: "My project" } as never);
    expect((await get(session, `/product/needs/${need.id}`)).json().need).toMatchObject({ title: "Mine", stateLabel: "Working" });
    expect((await get(session, `/product/projects/${project.id}`)).json().project.title).toBe("My project");
    expect((await get(session, `/product/why?type=NEED&id=${need.id}`)).json().why[0].question).toBe("Why is ORBI doing this?");
    expect((await get(other, `/product/needs/${need.id}`)).statusCode).toBe(404);
    expect((await get(other, `/product/projects/${project.id}`)).statusCode).toBe(404);
    expect((await get(other, `/product/why?type=NEED&id=${need.id}`)).statusCode).toBe(404);
    expect((await get(session, "/product/why?type=BOGUS&id=x")).statusCode).toBe(400);
    expect((await post(other, `/product/needs/${need.id}/pause`)).statusCode).toBe(404); // commands too
    expect((await post(other, `/product/needs/${need.id}/stop`)).statusCode).toBe(404);
  });

  it("pause → resume → stop through the product commands; a decision answer validates its choice and cannot be answered from another workspace", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Pausable", status: "EXECUTING" });
    const paused = (await post(session, `/product/needs/${need.id}/pause`)).json().need;
    expect(paused).toMatchObject({ state: "PAUSED", stateLabel: "Paused by you" });
    expect((await post(session, `/product/needs/${need.id}/pause`)).statusCode).toBe(409);
    expect((await post(session, `/product/needs/${need.id}/resume`)).json().need.state).not.toBe("PAUSED");
    const decision = await repos.decisionQueue.create({ needId: need.id, summary: "Pick a direction", urgency: "HIGH", requiresDecision: true, canBeBatched: false } as never);
    expect((await post(session, `/product/decisions/${decision.id}/answer`, {})).statusCode).toBe(400);
    expect((await post(other, `/product/decisions/${decision.id}/answer`, { choice: "ANSWER" })).statusCode).toBe(404);
    expect((await post(session, `/product/decisions/${decision.id}/answer`, { choice: "APPROVE" })).statusCode).toBe(400); // a plain question has no permission to grant
    expect((await post(session, `/product/decisions/${decision.id}/answer`, { choice: "ANSWER" })).json().result.outcome).toBe("RESOLVED");
    expect((await post(session, `/product/needs/${need.id}/stop`)).json().need.state).toBe("STOPPED");
    expect((await get(session, "/product/telemetry")).json().telemetry).toMatchObject({ needsPaused: 1, needsResumed: 1, needsStopped: 1, decisionsRequested: 1, decisionsAnswered: 1 });
  });

  it("the trust view is derived from the configured provider's report and never overclaims", async () => {
    // Execution off: nothing is isolated, so no isolation rows are shown at all.
    const off = (await get(session, "/product/trust")).json().trust;
    expect(off.execution.status).toBe("BLOCKED"); expect(off.executionSecurity).toEqual([]); expect(off.isolation.configured).toBe(false); expect(off.intelligence.mode).toBe("NONE");
    // Development, local provider: rows come from that provider's own report (application-level), never a stronger claim.
    const saved = { e: process.env.ORBINTU_NTU_EXECUTION, p: process.env.ORBINTU_NTU_SANDBOX_PARENT, m: process.env.ORBINTU_MODE };
    process.env.ORBINTU_NTU_EXECUTION = "on"; process.env.ORBINTU_NTU_SANDBOX_PARENT = "/tmp/orbintu-trust-test"; delete process.env.ORBINTU_MODE;
    try {
      const { trust } = (await get(session, "/product/trust")).json();
      const val = (id: string) => trust.executionSecurity.find((r: { id: string }) => r.id === id)?.value;
      expect(trust.execution.status).toBe("DEV_LOCAL"); expect(trust.execution.osBoundary).toBe(false);
      expect(val("NETWORK_ISOLATION")).toBe("Not proven"); expect(val("FILESYSTEM_ROOT_ISOLATION")).toBe("Application-level");
      expect(JSON.stringify(trust)).not.toMatch(/fully sandboxed|production[- ]secure|completely isolated/i);
    } finally {
      for (const [k, v] of [["ORBINTU_NTU_EXECUTION", saved.e], ["ORBINTU_NTU_SANDBOX_PARENT", saved.p], ["ORBINTU_MODE", saved.m]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it("corrections and person-model reads are scoped and validated", async () => {
    expect((await post(session, "/product/corrections", {})).statusCode).toBe(400);
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "x", status: "EXECUTING" });
    expect((await post(other, "/product/corrections", { correction: { kind: "NOT_WHAT_I_MEANT", needId: need.id, text: "no" } })).statusCode).toBe(404);
    expect((await post(session, "/product/corrections", { correction: { kind: "NOT_WHAT_I_MEANT", needId: need.id, text: "I meant the docs." } })).json().result.applied).toMatch(/kept what you first said/);
    expect((await get(session, "/product/how-orbi-works")).json().model).toMatchObject({ empty: true });
  });

  it("the legacy approval route now cancels the protected Work on a denial (same as the runtime's approval loop)", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Protected", status: "WAITING_USER" });
    const req = await repos.requirements.create({ needId: need.id, description: "r", status: "UNSATISFIED" });
    const node = (await repos.work.createWorkNodeIdempotent({ requirementId: req.id, demandAtomId: null, owner: "NTU", title: "w", compilationKey: `k-${need.id}`, compiledFrom: {} })).node;
    const capsule = await repos.taskCapsules.create({ needId: need.id, requirementId: req.id, workNodeId: node.id, owner: "NTU", title: "c", compiledContract: {}, compiledFromFingerprint: "f" } as never);
    const entry = await repos.decisionQueue.create({ needId: need.id, requirementId: req.id, summary: "Approve", urgency: "HIGH", requiresDecision: true, canBeBatched: false } as never);
    const approval = await repos.approvalRequests.create({ decisionQueueEntryId: entry.id, requestedBy: "NTU", needId: need.id, requirementId: req.id, taskCapsuleId: capsule.id, actionClass: "OTHER", scope: { needRef: need.id, actionClass: "OTHER", resourceScope: ["x"], allowedOperations: ["op"], prohibitedOperations: [] } as never, reason: "r", whatWillHappen: "op", stateObjectId: capsule.id, stateObjectType: "TASK_CAPSULE", stateVersionSnapshot: capsule.stateVersion } as never);
    const res = await post(session, "/decisions/respond", { approvalRequestId: approval.id, kind: "REJECT" });
    expect(res.statusCode).toBe(200);
    expect((await repos.taskCapsules.getById(capsule.id))!.validity).toBe("CANCEL");
    expect((await repos.work.getWorkNodeById(node.id))!.validity).toBe("CANCEL");
  });

  it("SOV0C the founder review of ORBINTU's interpretation is authenticated, workspace-scoped, validated, and Continue grants nothing", async () => {
    expect((await app.inject({ method: "GET", url: "/product/needs/00000000-0000-4000-8000-000000000000/review" })).statusCode).toBe(401);
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Get the tester build ready", desiredReality: "Five testers can use it", status: "UNDERSTANDING" });
    // REAL5B-S N1FIX: a bare Need with no real Requirement and no clarification is NOT_READY — it must
    // never claim "ORBINTU UNDERSTOOD"; give it one real Requirement so this test's actual subject
    // (auth/workspace-scoping/validation/Continue-grants-nothing on the review HTTP surface) is exercised
    // against a genuinely reviewable interpretation, not the exact empty state this milestone found defective.
    await repos.requirements.create({ needId: need.id, description: "The install guide works on a clean machine", status: "UNSATISFIED" });
    const review = (await get(session, `/product/needs/${need.id}/review`)).json().review;
    expect(review).toMatchObject({ heading: "ORBINTU UNDERSTOOD", need: "Get the tester build ready", reviewed: false, readiness: "REVIEWABLE", actions: ["CONTINUE", "CORRECT", "CANCEL"] });
    expect((await get(other, `/product/needs/${need.id}/review`)).statusCode).toBe(404);          // another workspace cannot read or review it
    expect((await post(other, `/product/needs/${need.id}/review`, { decision: "CONTINUE" })).statusCode).toBe(404);
    expect((await post(session, `/product/needs/${need.id}/review`, { decision: "DEPLOY" })).statusCode).toBe(400);
    expect((await post(session, `/product/needs/${need.id}/review`, { decision: "CONTINUE" })).json().result).toMatchObject({ recorded: "CONTINUE", grantsAuthority: false });
    expect((await get(session, `/product/needs/${need.id}/review`)).json().review.reviewed).toBe(true);
    expect((await repos.executionGrants.listByNeed(need.id))).toHaveLength(0);
  });

  it("BACKEND-02: CANCEL via the review route is the real stopNeedByUser — tenant-scoped, idempotent (a second Cancel 409s, never a duplicate transition), never implies the Need completed", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Cancel me", status: "UNDERSTANDING" });
    await repos.requirements.create({ needId: need.id, description: "r", status: "UNSATISFIED" });

    expect((await post(other, `/product/needs/${need.id}/review`, { decision: "CANCEL" })).statusCode).toBe(404); // another workspace cannot cancel it

    const first = await post(session, `/product/needs/${need.id}/review`, { decision: "CANCEL" });
    expect(first.statusCode).toBe(200);
    expect(first.json().result).toMatchObject({ recorded: "CANCEL", grantsAuthority: false });
    const cancelled = await repos.needs.getById(need.id);
    expect(cancelled!.status).toBe("CANCELLED"); // never COMPLETED — cancelling never implies the outcome was reached

    const second = await post(session, `/product/needs/${need.id}/review`, { decision: "CANCEL" }); // idempotent: refused, not silently repeated
    expect(second.statusCode).toBe(409);
  });

  it("BACKEND-02: a Need CONTINUEd, then CORRECTed, goes stale — the review must be re-earned, never silently kept valid against a changed interpretation", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Renew the passport", status: "UNDERSTANDING" });
    await repos.requirements.create({ needId: need.id, description: "Confirm the passport office appointment", status: "UNSATISFIED" });

    expect((await post(session, `/product/needs/${need.id}/review`, { decision: "CONTINUE" })).statusCode).toBe(200);
    expect((await get(session, `/product/needs/${need.id}/review`)).json().review).toMatchObject({ reviewed: true, reason: "REVIEWED" });

    const corrected = await post(session, "/product/corrections", { correction: { kind: "NOT_WHAT_I_MEANT", needId: need.id, text: "Actually the visa, not the passport." } });
    expect(corrected.statusCode).toBe(200);

    // BACKEND-02: the real staleness mechanism the earlier audit of this milestone found (`review-state.ts`'s
    // fingerprint/PRODUCT_CORRECTION_EVENT comparison) — a correction after CONTINUE must invalidate the
    // review, never let a stale "yes I saw this" stand for an interpretation the founder just said was wrong.
    const afterCorrection = (await get(session, `/product/needs/${need.id}/review`)).json().review;
    expect(afterCorrection.reviewed).toBe(false);
    expect(afterCorrection.reason).toBe("CORRECTED_AFTER_REVIEW");
  });

  it("BACKEND-02: a correction can no longer rewrite a CANCELLED Need or its Requirements (409, never a silent write)", async () => {
    const need = await repos.needs.create({ workspaceId: session.workspaceId, title: "Cancel then correct", status: "UNDERSTANDING" });
    const req = await repos.requirements.create({ needId: need.id, description: "original", status: "UNSATISFIED" });
    expect((await post(session, `/product/needs/${need.id}/review`, { decision: "CANCEL" })).statusCode).toBe(200);

    const rescope = await post(session, "/product/corrections", { correction: { kind: "CHANGE_PROJECT", needId: need.id, projectId: null } });
    expect(rescope.statusCode).toBe(409);
    const changeOutcome = await post(session, "/product/corrections", { correction: { kind: "CHANGE_OUTCOME", requirementId: req.id, text: "new description" } });
    expect(changeOutcome.statusCode).toBe(409);
    expect((await repos.requirements.getById(req.id))!.description).toBe("original"); // never silently written
  });
});
