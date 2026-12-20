import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { applyEvents, createEmptySharedState, ingestSignal, reconstructSharedState } from "../src/index.js";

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
  const seeded = await seedWorkspace(dbHandle.sql);
  workspaceId = seeded.workspaceId;
  userId = seeded.userId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

describe("reconstructSharedState — PR51 recovery readiness", () => {
  it("rebuilds the exact same SharedState a live ingestion run produced, from real persisted Events alone", async () => {
    let liveState = createEmptySharedState(workspaceId);

    for (let i = 0; i < 3; i++) {
      const result = await ingestSignal(repos.events, liveState, {
        workspaceId,
        userId,
        type: "SIGNAL_RECEIVED",
        source: "test-harness",
        idempotencyKey: `recovery-test-${i}`,
        provenance: { source: "USER", capturedAt: new Date().toISOString() },
        occurredAt: new Date().toISOString(),
      });
      liveState = result.state;
    }

    const reconstructed = await reconstructSharedState(repos, workspaceId);

    expect(reconstructed.version).toBe(3);
    expect(reconstructed).toEqual(liveState);
  });

  it("pages through a real event log larger than one page and still reconstructs correctly", async () => {
    let liveState = createEmptySharedState(workspaceId);
    for (let i = 0; i < 7; i++) {
      const result = await ingestSignal(repos.events, liveState, {
        workspaceId,
        userId,
        type: "SIGNAL_RECEIVED",
        source: "test-harness",
        idempotencyKey: `paged-${i}`,
        provenance: { source: "USER", capturedAt: new Date().toISOString() },
        occurredAt: new Date().toISOString(),
      });
      liveState = result.state;
    }

    const reconstructed = await reconstructSharedState(repos, workspaceId, { pageSize: 2 });
    expect(reconstructed).toEqual(liveState);
    expect(reconstructed.eventCounts.SIGNAL_RECEIVED).toBe(7);
  });

  it("is idempotent: reconstructing twice from the same real log yields identical state", async () => {
    await ingestSignal(repos.events, createEmptySharedState(workspaceId), {
      workspaceId,
      userId,
      type: "SIGNAL_RECEIVED",
      source: "test-harness",
      idempotencyKey: "idempotent-check",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      occurredAt: new Date().toISOString(),
    });

    const first = await reconstructSharedState(repos, workspaceId);
    const second = await reconstructSharedState(repos, workspaceId);
    expect(first).toEqual(second);
  });

  it("never leaks another workspace's Events into this reconstruction", async () => {
    await ingestSignal(repos.events, createEmptySharedState(workspaceId), {
      workspaceId,
      userId,
      type: "SIGNAL_RECEIVED",
      source: "test-harness",
      idempotencyKey: "this-workspace",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      occurredAt: new Date().toISOString(),
    });

    const other = await seedWorkspace(dbHandle.sql);
    await ingestSignal(repos.events, createEmptySharedState(other.workspaceId), {
      workspaceId: other.workspaceId,
      userId: other.userId,
      type: "SIGNAL_RECEIVED",
      source: "test-harness",
      idempotencyKey: "other-workspace",
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      occurredAt: new Date().toISOString(),
    });

    const reconstructed = await reconstructSharedState(repos, workspaceId);
    expect(reconstructed.version).toBe(1);
  });

  it("matches applyEvents replayed directly against the real, ordered event list", async () => {
    for (let i = 0; i < 2; i++) {
      await ingestSignal(repos.events, createEmptySharedState(workspaceId), {
        workspaceId,
        userId,
        type: "SIGNAL_RECEIVED",
        source: "test-harness",
        idempotencyKey: `direct-${i}`,
        provenance: { source: "USER", capturedAt: new Date().toISOString() },
        occurredAt: new Date().toISOString(),
      });
    }

    const realEvents = await repos.events.listByWorkspace(workspaceId);
    const expected = applyEvents(createEmptySharedState(workspaceId), realEvents);
    const reconstructed = await reconstructSharedState(repos, workspaceId);
    expect(reconstructed).toEqual(expected);
  });
});
