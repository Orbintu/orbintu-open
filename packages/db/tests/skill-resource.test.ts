import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { createDb, requireDatabaseUrl, resetDatabase, type Db } from "./helpers.js";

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

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

async function seedWorkspaceId(): Promise<string> {
  const user = await repos.users.create({ email: `${randomUUID()}@example.test` });
  const workspace = await repos.workspaces.create({ ownerUserId: user.id, name: "Test Workspace" });
  return workspace.id;
}

describe("SkillRepository", () => {
  it("creates and reads a Skill, and lists it by workspace", async () => {
    workspaceId = await seedWorkspaceId();
    const skill = await repos.skills.create({
      workspaceId,
      name: "Document review",
      description: "Can read and summarize scanned documents",
    });

    expect(await repos.skills.getById(skill.id)).toMatchObject({ name: "Document review" });
    const listed = await repos.skills.listByWorkspace(workspaceId);
    expect(listed.map((s) => s.id)).toContain(skill.id);
  });
});

describe("ResourceRepository", () => {
  it("creates and reads a Resource of each kind, and lists it by workspace", async () => {
    workspaceId = await seedWorkspaceId();
    const human = await repos.resources.create({
      workspaceId,
      kind: "HUMAN",
      name: "Alex",
      description: "Can file passport renewal in person",
    });
    const system = await repos.resources.create({
      workspaceId,
      kind: "SYSTEM",
      name: "Passport office portal",
      description: "Online renewal system",
    });

    expect(await repos.resources.getById(human.id)).toMatchObject({ kind: "HUMAN", name: "Alex" });
    const listed = await repos.resources.listByWorkspace(workspaceId);
    expect(listed.map((r) => r.id)).toEqual(expect.arrayContaining([human.id, system.id]));
  });

  it("rejects an invalid kind", async () => {
    workspaceId = await seedWorkspaceId();
    await expect(
      repos.resources.create({ workspaceId, kind: "NOT_REAL" as never, name: "x", description: "y" }),
    ).rejects.toThrow();
  });
});
