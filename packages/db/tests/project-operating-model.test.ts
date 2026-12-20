import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../src/errors.js";
import { createDb, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import type { ProjectRow, WorkspaceRow } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspace: WorkspaceRow;
let project: ProjectRow;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  const seeded = await seedWorkspace(dbHandle.db);
  workspace = seeded.workspace;
  project = await repos.projects.create({ workspaceId: workspace.id, title: "ORBINTU" });
});

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

describe("ProjectOperatingModelRepository — create/read", () => {
  it("creates a model with real world-fact and convention rows, and reads it back", async () => {
    const created = await repos.projectOperatingModels.create({
      workspaceId: workspace.id,
      projectId: project.id,
      purpose: "Ship the launch-ready web application",
      currentState: [{ id: "11111111-1111-4111-8111-111111111111", statement: "Project uses PostgreSQL", observedAt: new Date().toISOString() }],
      conventions: [{ id: "22222222-2222-4222-8222-222222222222", statement: "Use migrations for schema changes", createdAt: new Date().toISOString() }],
    });

    expect(created.currentState).toHaveLength(1);
    expect(created.currentState[0]!.statement).toBe("Project uses PostgreSQL");
    expect(created.conventions[0]!.statement).toBe("Use migrations for schema changes");
    expect(created.stateVersion).toBe(0);

    const fetched = await repos.projectOperatingModels.getById(created.id);
    expect(fetched?.id).toBe(created.id);
  });

  it("is looked up by Project (one operating model per Project)", async () => {
    const created = await repos.projectOperatingModels.create({ workspaceId: workspace.id, projectId: project.id });
    const byProject = await repos.projectOperatingModels.getByProject(project.id);
    expect(byProject?.id).toBe(created.id);
  });

  it("references Needs/Requirements/Resources/Evidence by id, never embedding them", async () => {
    const needId = "33333333-3333-4333-8333-333333333333";
    const created = await repos.projectOperatingModels.create({
      workspaceId: workspace.id,
      projectId: project.id,
      activeNeedRefs: [needId],
      requirementRefs: [needId],
    });
    expect(created.activeNeedRefs).toEqual([needId]);
    expect(created.requirementRefs).toEqual([needId]);
  });

  it("rejects a second operating model for the same Project (unique project_id)", async () => {
    await repos.projectOperatingModels.create({ workspaceId: workspace.id, projectId: project.id });
    await expect(repos.projectOperatingModels.create({ workspaceId: workspace.id, projectId: project.id })).rejects.toThrow();
  });
});

describe("ProjectOperatingModelRepository — updateWithVersion (real optimistic concurrency)", () => {
  it("replaces the currentState array wholesale and bumps stateVersion", async () => {
    const created = await repos.projectOperatingModels.create({
      workspaceId: workspace.id,
      projectId: project.id,
      currentState: [{ id: "11111111-1111-4111-8111-111111111111", statement: "Project uses PostgreSQL", observedAt: new Date().toISOString() }],
    });

    const updated = await repos.projectOperatingModels.updateWithVersion(created.id, created.stateVersion, {
      currentState: [{ id: "44444444-4444-4444-8444-444444444444", statement: "Project now uses SQLite", observedAt: new Date().toISOString() }],
    });

    expect(updated.currentState).toHaveLength(1);
    expect(updated.currentState[0]!.statement).toBe("Project now uses SQLite");
    expect(updated.stateVersion).toBe(created.stateVersion + 1);
  });

  it("throws ConcurrencyConflictError on a stale expectedVersion", async () => {
    const created = await repos.projectOperatingModels.create({ workspaceId: workspace.id, projectId: project.id });
    await repos.projectOperatingModels.updateWithVersion(created.id, created.stateVersion, { purpose: "Updated once" });

    await expect(
      repos.projectOperatingModels.updateWithVersion(created.id, created.stateVersion, { purpose: "Updated twice, stale version" }),
    ).rejects.toThrow(ConcurrencyConflictError);
  });

  it("throws NotFoundError for a model that does not exist", async () => {
    await expect(
      repos.projectOperatingModels.updateWithVersion("00000000-0000-4000-8000-000000000000", 0, { purpose: "x" }),
    ).rejects.toThrow(NotFoundError);
  });
});
