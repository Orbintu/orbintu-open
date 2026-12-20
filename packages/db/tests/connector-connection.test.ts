import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { NotFoundError } from "../src/errors.js";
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

describe("ConnectorConnectionRepository", () => {
  it("creates a connection defaulting to CONNECTED with least-privilege scopes", async () => {
    const created = await repos.connectorConnections.create({
      workspaceId: workspace.id,
      type: "GITHUB",
      scopes: ["repo:read"],
    });

    expect(created.status).toBe("CONNECTED");
    expect(created.scopes).toEqual(["repo:read"]);

    const fetched = await repos.connectorConnections.getById(created.id);
    expect(fetched?.id).toBe(created.id);
  });

  it("lists connections by workspace", async () => {
    await repos.connectorConnections.create({ workspaceId: workspace.id, type: "GITHUB" });
    await repos.connectorConnections.create({ workspaceId: workspace.id, type: "SLACK" });

    const listed = await repos.connectorConnections.listByWorkspace(workspace.id);
    expect(listed).toHaveLength(2);
  });

  it("revoking a connection is a real, recorded status change — never a hard delete", async () => {
    const created = await repos.connectorConnections.create({ workspaceId: workspace.id, type: "GITHUB" });

    const revoked = await repos.connectorConnections.updateStatus(created.id, {
      status: "REVOKED",
      revokedAt: new Date(),
      statusReason: "user revoked access",
    });

    expect(revoked.status).toBe("REVOKED");
    expect(revoked.revokedAt).not.toBeNull();

    const stillThere = await repos.connectorConnections.getById(created.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere?.status).toBe("REVOKED");
  });

  it("records a real sync timestamp without changing status", async () => {
    const created = await repos.connectorConnections.create({ workspaceId: workspace.id, type: "GITHUB" });
    const now = new Date();
    const synced = await repos.connectorConnections.updateStatus(created.id, { status: "CONNECTED", lastSyncedAt: now });
    expect(synced.lastSyncedAt?.getTime()).toBe(now.getTime());
  });

  it("throws NotFoundError for a connection that does not exist", async () => {
    await expect(
      repos.connectorConnections.updateStatus("00000000-0000-4000-8000-000000000000", { status: "REVOKED" }),
    ).rejects.toThrow(NotFoundError);
  });
});
