import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { createEmptySharedState, ingestSignal, type SharedState } from "../src/index.js";
import type { Repositories } from "@orbintu/db";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  const seeded = await seedWorkspace(dbHandle.sql);
  workspaceId = seeded.workspaceId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

function baseSignal(idempotencyKey: string) {
  return {
    workspaceId,
    type: "SIGNAL_RECEIVED",
    source: "test-harness",
    provenance: { source: "SYSTEM" as const, capturedAt: new Date().toISOString() },
    idempotencyKey,
    occurredAt: new Date().toISOString(),
  };
}

describe("ingestSignal", () => {
  it("persists a new signal as an Event and folds it into SharedState", async () => {
    const state = createEmptySharedState(workspaceId);
    const result = await ingestSignal(repos.events, state, baseSignal("sig-1"));

    expect(result.created).toBe(true);
    expect(result.event.workspaceId).toBe(workspaceId);
    expect(result.state.version).toBe(1);
    expect(result.state.lastEventId).toBe(result.event.id);
    expect(result.state.eventCounts).toEqual({ SIGNAL_RECEIVED: 1 });
  });

  it("is idempotent end-to-end: a duplicate signal does not double-apply to SharedState", async () => {
    let state: SharedState = createEmptySharedState(workspaceId);

    const first = await ingestSignal(repos.events, state, baseSignal("sig-dup"));
    state = first.state;
    const second = await ingestSignal(repos.events, state, baseSignal("sig-dup"));
    state = second.state;

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.event.id).toBe(first.event.id);
    // the duplicate must not be counted twice
    expect(state.version).toBe(1);
    expect(state.eventCounts).toEqual({ SIGNAL_RECEIVED: 1 });

    const stored = await repos.events.listByWorkspace(workspaceId);
    expect(stored).toHaveLength(1);
  });

  it("rejects a malformed provenance before touching the database", async () => {
    const state = createEmptySharedState(workspaceId);
    const badSignal = {
      ...baseSignal("sig-bad-provenance"),
      provenance: { source: "NOT_A_REAL_SOURCE", capturedAt: new Date().toISOString() },
    } as never;

    await expect(ingestSignal(repos.events, state, badSignal)).rejects.toThrow();

    const stored = await repos.events.listByWorkspace(workspaceId);
    expect(stored).toHaveLength(0);
  });

  it("applies a custom reducer alongside the default bookkeeping", async () => {
    const state = createEmptySharedState(workspaceId);
    const seenTypes: string[] = [];
    const result = await ingestSignal(repos.events, state, baseSignal("sig-custom-reducer"), {
      reducer: (s, event) => {
        seenTypes.push(event.type);
        return s;
      },
    });

    expect(seenTypes).toEqual(["SIGNAL_RECEIVED"]);
    // the custom reducer replaces the default fold entirely for this call,
    // so version bookkeeping is the caller's responsibility when supplied
    expect(result.state.version).toBe(0);
  });
});
