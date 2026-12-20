import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { createDb, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import type { WorkspaceRow } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspace: WorkspaceRow;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  workspace = (await seedWorkspace(dbHandle.db)).workspace;
});

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

describe("ResourceGraphEdgeRepository", () => {
  it("creates a real Requirement-uses-Resource edge and finds it from both directions", async () => {
    const requirementId = randomUUID();
    const resourceId = randomUUID();

    const edge = await repos.resourceGraphEdges.create({
      workspaceId: workspace.id,
      fromType: "REQUIREMENT",
      fromRef: requirementId,
      relation: "USES",
      toType: "RESOURCE",
      toRef: resourceId,
    });

    expect(edge.relation).toBe("USES");

    const fromRequirement = await repos.resourceGraphEdges.listFrom(workspace.id, "REQUIREMENT", requirementId);
    expect(fromRequirement.map((e) => e.id)).toEqual([edge.id]);

    const toResource = await repos.resourceGraphEdges.listTo(workspace.id, "RESOURCE", resourceId);
    expect(toResource.map((e) => e.id)).toEqual([edge.id]);
  });

  it("creates a real Resource-provides-Capability edge", async () => {
    const resourceId = randomUUID();
    const capabilityId = randomUUID();

    await repos.resourceGraphEdges.create({
      workspaceId: workspace.id,
      fromType: "RESOURCE",
      fromRef: resourceId,
      relation: "PROVIDES",
      toType: "CAPABILITY",
      toRef: capabilityId,
    });

    const edges = await repos.resourceGraphEdges.listFrom(workspace.id, "RESOURCE", resourceId);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.toType).toBe("CAPABILITY");
  });

  it("never confuses two different node ids with the same type", async () => {
    const requirementA = randomUUID();
    const requirementB = randomUUID();
    const resourceId = randomUUID();

    await repos.resourceGraphEdges.create({ workspaceId: workspace.id, fromType: "REQUIREMENT", fromRef: requirementA, relation: "USES", toType: "RESOURCE", toRef: resourceId });

    const forA = await repos.resourceGraphEdges.listFrom(workspace.id, "REQUIREMENT", requirementA);
    const forB = await repos.resourceGraphEdges.listFrom(workspace.id, "REQUIREMENT", requirementB);
    expect(forA).toHaveLength(1);
    expect(forB).toHaveLength(0);
  });

  it("delete removes exactly the named edge", async () => {
    const requirementId = randomUUID();
    const resourceId = randomUUID();
    const skillId = randomUUID();

    const edge1 = await repos.resourceGraphEdges.create({ workspaceId: workspace.id, fromType: "REQUIREMENT", fromRef: requirementId, relation: "USES", toType: "RESOURCE", toRef: resourceId });
    await repos.resourceGraphEdges.create({ workspaceId: workspace.id, fromType: "REQUIREMENT", fromRef: requirementId, relation: "USES", toType: "SKILL", toRef: skillId });

    await repos.resourceGraphEdges.delete(edge1.id);

    const remaining = await repos.resourceGraphEdges.listFrom(workspace.id, "REQUIREMENT", requirementId);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.toType).toBe("SKILL");
  });
});

describe("ResourceGraphEdgeRepository — POR-06 tenant boundary", () => {
  it("never returns another workspace's real edge, even for the exact same fromType/fromRef", async () => {
    const otherWorkspace = (await seedWorkspace(dbHandle.db)).workspace;
    const requirementId = randomUUID();
    const resourceId = randomUUID();

    await repos.resourceGraphEdges.create({
      workspaceId: otherWorkspace.id,
      fromType: "REQUIREMENT",
      fromRef: requirementId,
      relation: "USES",
      toType: "RESOURCE",
      toRef: resourceId,
    });

    const fromThisWorkspace = await repos.resourceGraphEdges.listFrom(workspace.id, "REQUIREMENT", requirementId);
    expect(fromThisWorkspace).toHaveLength(0);

    const fromOtherWorkspace = await repos.resourceGraphEdges.listFrom(otherWorkspace.id, "REQUIREMENT", requirementId);
    expect(fromOtherWorkspace).toHaveLength(1);
  });

  it("never returns another workspace's real edge via listTo either", async () => {
    const otherWorkspace = (await seedWorkspace(dbHandle.db)).workspace;
    const requirementId = randomUUID();
    const resourceId = randomUUID();

    await repos.resourceGraphEdges.create({
      workspaceId: otherWorkspace.id,
      fromType: "REQUIREMENT",
      fromRef: requirementId,
      relation: "USES",
      toType: "RESOURCE",
      toRef: resourceId,
    });

    expect(await repos.resourceGraphEdges.listTo(workspace.id, "RESOURCE", resourceId)).toHaveLength(0);
    expect(await repos.resourceGraphEdges.listTo(otherWorkspace.id, "RESOURCE", resourceId)).toHaveLength(1);
  });
});
