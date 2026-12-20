import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { ReasoningTimeoutError, type ReasoningProvider, type ReasoningResult } from "@orbintu/model-gateway";
import { SIGNAL_CATEGORIES, type SignalCategory } from "@orbintu/orbi-core";
import { handlePersonalRuntimeEvent } from "../src/index.js";
import { loadNeedSignals, signalInputsForR } from "../src/need-signals.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * BACKEND-05b — semantic stability. Classification is evidence about HOW to handle a Signal, never permission to discard
 * what it says: an explicit correction beats prior inference whatever category the model drew, a correction/update never
 * vanishes as NO_ACTION, exploration never becomes Requirements/Work, and every Signal-resolution model call is recorded.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});
afterAll(async () => {
  await dbHandle.sql.end();
});
beforeEach(async () => {
  ({ workspaceId, userId } = await seedWorkspace(dbHandle.sql));
});
afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

type Resolution = { category: SignalCategory; confidence?: number; relatesToExisting?: { needRef: string; effect: "REPLACES_DESIRED_REALITY" | "CORRECTS_UNDERSTANDING" | "ADDS_INFORMATION" } };
const resolving = (r: Resolution, extra: Partial<ReasoningResult> = {}): ReasoningProvider => ({
  name: "test-provider",
  profile: { providerClass: "CLOUD_API", billingClass: "FREE_DEVELOPMENT", model: "test-model", structuredOutput: "PROMPT_ONLY", toolSupport: "NONE", source: "OPERATOR_CONFIGURATION" },
  async reason() {
    return { content: JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: r.category, rationale: "test", confidence: r.confidence ?? 0.85, alternativeCategories: [], ...(r.relatesToExisting ? { relatesToExisting: r.relatesToExisting } : {}) }), ...extra };
  },
});
const handle = (provider: ReasoningProvider, text: string, extra: Record<string, unknown> = {}, key: string = randomUUID()) =>
  handlePersonalRuntimeEvent(
    { events: repos.events, needs: repos.needs, providerInvocations: repos.providerInvocations, decisionSink: repos.decisionQueue, projectSource: repos.projects, reasoningProvider: provider, ...extra } as never,
    { workspaceId, userId, type: "USER_MESSAGE", source: "test", idempotencyKey: key, rawSignalText: text },
  );
const needSignals = async (needId: string) => loadNeedSignals(repos.events, workspaceId, needId);

const OLD_DESIRED = "Ready for five designated trusted testers.";
const CHANGE_TEXT = "Actually, forget five testers — I now want the build ready for a public beta with two hundred users.";
const mkTesterNeed = () => repos.needs.create({ workspaceId, title: "Get the ORBINTU build ready for five trusted testers", desiredReality: OLD_DESIRED, status: "UNDERSTANDING" });

describe("A. explicit user correction outranks prior inference", () => {
  it("replaces the desired reality on the SAME Need, keeps the old value as provenance, never duplicates the Need", async () => {
    const need = await mkTesterNeed();
    const before = need.stateVersion;
    const result = await handle(resolving({ category: "GOAL", relatesToExisting: { needRef: need.id, effect: "REPLACES_DESIRED_REALITY" } }), CHANGE_TEXT);

    expect(result.state).toBe("WAITING");
    expect(result.needId).toBe(need.id);
    const needs = await repos.needs.listByWorkspace(workspaceId);
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ id: need.id, desiredReality: CHANGE_TEXT, title: need.title });
    expect(needs[0]!.stateVersion).toBeGreaterThan(before);

    const followUps = (await needSignals(need.id)).followUps;
    expect(followUps).toHaveLength(1);
    expect(followUps[0]).toMatchObject({
      role: "FOLLOW_UP", effect: "REPLACES_DESIRED_REALITY", rawSignalText: CHANGE_TEXT, classifiedAs: "GOAL",
      change: { field: "desiredReality", oldValue: OLD_DESIRED, newValue: CHANGE_TEXT, source: "USER_DECLARED", signalEventId: result.eventId, needStateVersionBefore: before },
    });
    expect(Number.isNaN(Date.parse(followUps[0]!.change!.at))).toBe(false);
    // R is told it is a change of what the person wants, and that it outranks the earlier reading.
    expect(signalInputsForR(need.title, await needSignals(need.id)).explicitUserInstructions[0]).toMatch(/change of what they want.*supersedes/);
  });

  it("replaying the same Signal does not apply the change twice or add a second Need", async () => {
    const need = await mkTesterNeed();
    const key = randomUUID();
    const provider = resolving({ category: "NEED", relatesToExisting: { needRef: need.id, effect: "REPLACES_DESIRED_REALITY" } });
    await handle(provider, CHANGE_TEXT, {}, key);
    const afterFirst = (await repos.needs.getById(need.id))!;
    await handle(provider, CHANGE_TEXT, {}, key);
    const afterSecond = (await repos.needs.getById(need.id))!;
    expect(afterSecond.stateVersion).toBe(afterFirst.stateVersion);
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
    expect((await needSignals(need.id)).followUps).toHaveLength(1);
  });

  it("a low-confidence replacement is NOT applied — the person is asked instead (low confidence + consequence: do not assume)", async () => {
    const need = await mkTesterNeed();
    const result = await handle(resolving({ category: "GOAL", confidence: 0.3, relatesToExisting: { needRef: need.id, effect: "REPLACES_DESIRED_REALITY" } }), CHANGE_TEXT);
    expect(result.state).toBe("USER_DECISION_REQUIRED");
    expect((await repos.needs.getById(need.id))!.desiredReality).toBe(OLD_DESIRED);
    expect(await repos.decisionQueue.listByNeed(need.id)).toHaveLength(1);
    expect((await needSignals(need.id)).followUps[0]!.change).toBeUndefined();
  });

  it("a reference to a Need that does not exist, or belongs to another workspace, is discarded and mutates nothing", async () => {
    const need = await mkTesterNeed();
    const other = await seedWorkspace(dbHandle.sql);
    const foreign = await repos.needs.create({ workspaceId: other.workspaceId, title: "Someone else's need", desiredReality: "Theirs.", status: "UNDERSTANDING" });
    for (const ref of [randomUUID(), foreign.id]) {
      const result = await handle(resolving({ category: "NO_ACTION", relatesToExisting: { needRef: ref, effect: "REPLACES_DESIRED_REALITY" } }), CHANGE_TEXT);
      expect(result.steps).toEqual(expect.arrayContaining([{ step: "EXISTING_NEED_REF", outcome: "UNKNOWN_REF_DROPPED" }]));
      expect(result.state).toBe("NO_ACTION");
    }
    expect((await repos.needs.getById(need.id))!.desiredReality).toBe(OLD_DESIRED);
    expect((await repos.needs.getById(foreign.id))!.desiredReality).toBe("Theirs.");
  });

  it("does not silently mutate unrelated state: other Needs, the title and the status are untouched", async () => {
    const need = await mkTesterNeed();
    const unrelated = await repos.needs.create({ workspaceId, title: "Backend reliability review", desiredReality: "Reliable.", status: "UNDERSTANDING" });
    await handle(resolving({ category: "GOAL", relatesToExisting: { needRef: need.id, effect: "REPLACES_DESIRED_REALITY" } }), CHANGE_TEXT);
    expect(await repos.needs.getById(unrelated.id)).toMatchObject({ desiredReality: "Reliable.", stateVersion: unrelated.stateVersion });
    expect(await repos.needs.getById(need.id)).toMatchObject({ title: need.title, status: "UNDERSTANDING" });
  });
});

describe("B. an update or correction of something the person already has never vanishes as NO_ACTION", () => {
  it('"the backend API, not the website" corrects the existing Need even when classified NO_ACTION', async () => {
    const need = await repos.needs.create({ workspaceId, title: "Get the website ready for five trusted testers", status: "UNDERSTANDING" });
    const text = "No — I did not mean the marketing site. The tester readiness I keep talking about is the backend API, not the website.";
    const result = await handle(resolving({ category: "NO_ACTION", relatesToExisting: { needRef: need.id, effect: "CORRECTS_UNDERSTANDING" } }), text);
    expect(result.state).toBe("WAITING");
    expect(result.needId).toBe(need.id);
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1); // no new Need merely because a correction exists
    const signals = await needSignals(need.id);
    expect(signals.followUps[0]).toMatchObject({ role: "FOLLOW_UP", effect: "CORRECTS_UNDERSTANDING", rawSignalText: text, classifiedAs: "NO_ACTION" });
    expect(signalInputsForR(need.title, signals).explicitUserInstructions[0]).toMatch(/correction from the person.*supersedes/);
  });

  it('"FYI the staging database moved" is linked as INFORMATION to the Need it is about — no new Need, no Work', async () => {
    const need = await repos.needs.create({ workspaceId, title: "Verify staging is healthy after infrastructure changes", status: "UNDERSTANDING" });
    const result = await handle(resolving({ category: "NO_ACTION", relatesToExisting: { needRef: need.id, effect: "ADDS_INFORMATION" } }), "FYI the staging database was migrated to the new region yesterday.");
    expect(result.state).toBe("WAITING");
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
    expect((await needSignals(need.id)).followUps[0]).toMatchObject({ role: "INFORMATION", effect: "ADDS_INFORMATION" });
  });

  it("NO_ACTION stays valid when the Signal genuinely has no canonical effect", async () => {
    await mkTesterNeed();
    const result = await handle(resolving({ category: "NO_ACTION" }), "Thanks!");
    expect(result.state).toBe("NO_ACTION");
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
  });
});

describe("C. benign classification variance does not change what is persisted", () => {
  const ACTIONABLE: SignalCategory[] = ["NEED", "GOAL", "TASK", "KNOWLEDGE"];
  const shape = async (category: SignalCategory, text: string) => {
    const { workspaceId: ws, userId: u } = await seedWorkspace(dbHandle.sql);
    const res = await handlePersonalRuntimeEvent({ events: repos.events, needs: repos.needs, reasoningProvider: resolving({ category }) }, { workspaceId: ws, userId: u, type: "USER_MESSAGE", source: "test", idempotencyKey: randomUUID(), rawSignalText: text });
    const needs = await repos.needs.listByWorkspace(ws);
    // desiredReality is deliberately NOT compared: only a GOAL states a desired reality outright (BACKEND-05); for every other label the person's verbatim words reach R through USER_DECLARED instead, so provenance stays separate.
    return { state: res.state, count: needs.length, title: needs[0]?.title, status: needs[0]?.status, originatingEvent: needs[0]?.originatingEventId === res.eventId };
  };

  it("the same words classified NEED / GOAL / TASK / KNOWLEDGE create the same single Need", async () => {
    const text = "I want to actually understand how our event ledger works, so please help me learn it.";
    const shapes = await Promise.all(ACTIONABLE.map((c) => shape(c, text)));
    for (const s of shapes) expect(s).toEqual(shapes[0]);
    expect(shapes[0]).toMatchObject({ state: "WAITING", count: 1, title: text, status: "POSSIBLE", originatingEvent: true });
  });

  it("an explicit replacement is honoured identically whichever category the model drew", async () => {
    const results: (string | null)[] = [];
    for (const category of ["NEED", "GOAL", "TASK", "KNOWLEDGE", "INFORMATION_UPDATE", "NO_ACTION"] as SignalCategory[]) {
      const need = await mkTesterNeed();
      await handle(resolving({ category, relatesToExisting: { needRef: need.id, effect: "REPLACES_DESIRED_REALITY" } }), CHANGE_TEXT);
      results.push((await repos.needs.getById(need.id))!.desiredReality);
      await resetDatabase(dbHandle.sql);
      ({ workspaceId, userId } = await seedWorkspace(dbHandle.sql));
    }
    expect(new Set(results)).toEqual(new Set([CHANGE_TEXT]));
  });

  it("every category is handled without throwing and without silently losing a stored Signal", async () => {
    for (const category of SIGNAL_CATEGORIES) {
      const result = await handle(resolving({ category: category as SignalCategory }), `a signal classified ${category}`);
      expect(result.eventId).toBeTruthy();
      expect(["WAITING", "NO_ACTION", "USER_DECISION_REQUIRED"]).toContain(result.state);
    }
  });
});

describe("D. exploration never becomes Requirements or Work", () => {
  const TEXT = "I'm just curious whether we could support offline mode someday. No plans, just thinking out loud.";

  it("creates no Need, no Requirements and no Work, and the Signal stays saved verbatim and processed", async () => {
    const result = await handle(resolving({ category: "EXPLORATION" }), TEXT);
    expect(result.state).toBe("NO_ACTION");
    expect(result.steps).toEqual(expect.arrayContaining([{ step: "EXPLORATION_SIGNAL", outcome: "NOTED_NO_NEED_OR_WORK" }]));
    expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(0);
    for (const table of ["requirements", "work_nodes", "task_capsules", "execution_grants"]) expect((await dbHandle.sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0]!.n).toBe(0);
    const saved = (await repos.events.listByWorkspace(workspaceId)).find((e) => e.id === result.eventId)!;
    expect((saved.payload as { rawSignalText: string }).rawSignalText).toBe(TEXT);
    expect(saved.processedAt).toBeTruthy();
  });

  it("exploration that is really about a Need the person already has is attached there as information — still no Requirements or Work", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Support offline mode", status: "UNDERSTANDING" });
    const result = await handle(resolving({ category: "EXPLORATION", relatesToExisting: { needRef: need.id, effect: "ADDS_INFORMATION" } }), TEXT);
    expect(result.state).toBe("WAITING");
    expect((await needSignals(need.id)).followUps[0]).toMatchObject({ role: "INFORMATION", classifiedAs: "EXPLORATION" });
    expect(await repos.requirements.listByNeed(need.id)).toHaveLength(0);
  });
});

describe("F + G. every Signal-resolution model call is recorded, with safe routing metadata", () => {
  const routed: Partial<ReasoningResult> = {
    metadata: {
      model: "nvidia/test-model",
      requestId: "req-1",
      routing: { provider: "NVIDIA_NIM", modelId: "nvidia/test-model", reasons: ["LIFECYCLE_EVALUATING", "CAPABILITY_MATCH", "PRIVACY_ELIGIBLE", "BILLING_ELIGIBLE"], rejected: [{ provider: "NVIDIA_NIM", modelId: "other", reason: "NOT_APPROVED" }] },
    },
  };

  it("records a provider_invocations row for the Signal-resolution call with tenant, trace, model, billing class and queryable routing reasons", async () => {
    const result = await handle(resolving({ category: "NEED" }, routed), "Get the tester build ready.");
    const rows = await repos.providerInvocations.listByWorkspace(workspaceId);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({ purpose: "SIGNAL_RESOLUTION", workspaceId, userId, traceId: result.eventId, providerName: "NVIDIA_NIM", model: "nvidia/test-model", billingClass: "FREE_DEVELOPMENT", succeeded: true, failureClass: "NONE", retryCount: 0 });
    expect(row.routing).toMatchObject({ modelId: "nvidia/test-model", reasons: expect.arrayContaining(["LIFECYCLE_EVALUATING", "BILLING_ELIGIBLE"]), rejected: [{ modelId: "other", reason: "NOT_APPROVED" }] });

    // G: queryable in SQL, not only readable in memory.
    const hit = await dbHandle.sql`SELECT count(*)::int AS n FROM provider_invocations WHERE workspace_id = ${workspaceId} AND routing->'reasons' ? 'LIFECYCLE_EVALUATING'`;
    expect(hit[0]!.n).toBe(1);
  });

  it("stores no prompt, signal text, response or credential in the row", async () => {
    await handle(resolving({ category: "NEED" }, { ...routed, content: JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "SECRET-REASONING", confidence: 0.9, alternativeCategories: [] }) }), "my very private sentence");
    const dump = JSON.stringify(await dbHandle.sql`SELECT * FROM provider_invocations`);
    expect(dump).not.toContain("my very private sentence");
    expect(dump).not.toContain("SECRET-REASONING");
    expect(dump.toLowerCase()).not.toContain("authorization");
    expect(dump.toLowerCase()).not.toContain("bearer");
  });

  it("a failed Signal-resolution call (timeout) is recorded too, and the Signal stays retryable", async () => {
    const timingOut: ReasoningProvider = { name: "slow", profile: resolving({ category: "NEED" }).profile, async reason() { throw new ReasoningTimeoutError("slow", 30_000); } };
    const result = await handle(timingOut, "Get the tester build ready.");
    expect(result.state).toBe("FAILED_RECOVERABLY");
    const rows = await repos.providerInvocations.listByWorkspace(workspaceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: "SIGNAL_RESOLUTION", succeeded: false, failureClass: "TIMEOUT", model: "test-model", billingClass: "FREE_DEVELOPMENT" });
  });
});
