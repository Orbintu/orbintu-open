import { randomUUID } from "node:crypto";
import { createDb, createRepositories, type Db } from "@orbintu/db";
import type postgres from "postgres";

export function requireDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL must be set — see packages/policies/AGENTS.md for the Docker command");
  }
  return databaseUrl;
}

export async function resetDatabase(sqlClient: postgres.Sql) {
  await sqlClient`
    TRUNCATE TABLE
      ntu_events, ntu_runs, task_capsules, work_nodes, evidence_links, evidence,
      demand_atoms, requirements, needs, events, projects, goals, workspaces, users
    RESTART IDENTITY CASCADE
  `;
}

export async function seedWorkspace(sqlClient: postgres.Sql) {
  const [user] = await sqlClient<{ id: string }[]>`
    INSERT INTO users (email) VALUES (${`${randomUUID()}@example.test`}) RETURNING id
  `;
  const [workspace] = await sqlClient<{ id: string }[]>`
    INSERT INTO workspaces (owner_user_id, name) VALUES (${user!.id}, 'Test Workspace') RETURNING id
  `;
  return { userId: user!.id, workspaceId: workspace!.id };
}

export { createDb, createRepositories };
export type { Db };
