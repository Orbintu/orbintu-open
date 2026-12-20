import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedUser, type Db } from "./helpers.js";
import { authenticateUser, EmailAlreadyRegisteredError, InvalidCredentialsError, registerUser, verifySession } from "../src/index.js";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

describe("registerUser", () => {
  it("creates a real User, a real owned Workspace, and a real, immediately-usable Session", async () => {
    const result = await registerUser(repos, "new-user@example.test", "a-real-password");

    const user = await repos.users.getByEmail("new-user@example.test");
    expect(user).not.toBeNull();
    expect(user?.passwordHash).not.toBeNull();
    expect(user?.passwordHash).not.toContain("a-real-password");

    const workspace = await repos.workspaces.getById(result.workspaceId);
    expect(workspace?.ownerUserId).toBe(user?.id);

    const verified = await verifySession(repos, result.token);
    expect(verified?.userId).toBe(user?.id);
  });

  it("refuses to register a duplicate email", async () => {
    await registerUser(repos, "duplicate@example.test", "password-one");
    await expect(registerUser(repos, "duplicate@example.test", "password-two")).rejects.toBeInstanceOf(EmailAlreadyRegisteredError);
  });
});

describe("authenticateUser", () => {
  it("returns a real, usable session for the correct password", async () => {
    await registerUser(repos, "login-test@example.test", "the-real-password");

    const { token } = await authenticateUser(repos, "login-test@example.test", "the-real-password");
    const verified = await verifySession(repos, token);
    expect(verified).not.toBeNull();
  });

  it("refuses an incorrect password", async () => {
    await registerUser(repos, "wrong-password-test@example.test", "the-real-password");
    await expect(authenticateUser(repos, "wrong-password-test@example.test", "not-the-password")).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it("refuses a nonexistent email with the same error as a wrong password — never revealing which emails are registered", async () => {
    await expect(authenticateUser(repos, "nobody@example.test", "anything")).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it("refuses to authenticate a passwordless (legacy single-tenant demo) user", async () => {
    const legacyUser = await seedUser(dbHandle.sql);
    const row = await repos.users.getById(legacyUser.userId);
    expect(row?.passwordHash).toBeNull();

    await expect(authenticateUser(repos, row!.email, "anything")).rejects.toBeInstanceOf(InvalidCredentialsError);
  });
});
