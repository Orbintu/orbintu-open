import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { runWakeEngine } from "../src/index.js";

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
  workspaceId = (await seedWorkspace(dbHandle.sql)).workspaceId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

describe("runWakeEngine — real, bounded, no busy polling", () => {
  it("resolves a real, due TIME WaitCondition and leaves an unresolved one untouched", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Renew passport", status: "WAITING_INFORMATION" });
    const due = await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "Renewal window opens", wakeAt: new Date(Date.now() - 1000) });
    const notYetDue = await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "Far future check", wakeAt: new Date(Date.now() + 60 * 60 * 1000) });

    const result = await runWakeEngine({ waitConditions: repos.waitConditions });

    expect(result.woken.map((w) => w.waitConditionId)).toEqual([due.id]);
    expect(result.rescheduled).toEqual([]);

    const resolvedRow = await repos.waitConditions.getById(due.id);
    expect(resolvedRow?.resolved).toBe(true);
    const untouchedRow = await repos.waitConditions.getById(notYetDue.id);
    expect(untouchedRow?.resolved).toBe(false);
  });

  it("reschedules a real recurring TIME WaitCondition to its next occurrence, rather than un-resolving it", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Weekly check-in", status: "EXECUTING" });
    const wakeAt = new Date(Date.now() - 1000);
    const original = await repos.waitConditions.create({
      needId: need.id,
      kind: "TIME",
      description: "Weekly check-in due",
      wakeAt,
      recurrenceRule: { frequency: "WEEKLY", interval: 1, dayOfWeek: wakeAt.getUTCDay() },
    });

    const result = await runWakeEngine({ waitConditions: repos.waitConditions });

    expect(result.rescheduled).toHaveLength(1);
    expect(result.rescheduled[0]!.previousWaitConditionId).toBe(original.id);

    const originalRow = await repos.waitConditions.getById(original.id);
    expect(originalRow?.resolved).toBe(true);

    const nextRow = await repos.waitConditions.getById(result.rescheduled[0]!.nextWaitConditionId);
    expect(nextRow?.resolved).toBe(false);
    expect(nextRow?.recurrenceRule).toEqual({ frequency: "WEEKLY", interval: 1, dayOfWeek: wakeAt.getUTCDay() });
    expect(nextRow?.wakeAt?.getTime()).toBe(wakeAt.getTime() + 7 * 24 * 60 * 60 * 1000);

    const stillDue = await repos.waitConditions.listByNeed(need.id);
    expect(stillDue.filter((w) => !w.resolved)).toHaveLength(1);
  });

  it("does nothing when no real condition is due", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Something later", status: "EXECUTING" });
    await repos.waitConditions.create({ needId: need.id, kind: "TIME", description: "Later", wakeAt: new Date(Date.now() + 60 * 60 * 1000) });

    const result = await runWakeEngine({ waitConditions: repos.waitConditions });
    expect(result.woken).toEqual([]);
    expect(result.rescheduled).toEqual([]);
  });
});
