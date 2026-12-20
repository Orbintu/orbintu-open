import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createRepositories, type Repositories } from "../src/repositories/index.js";
import { ConcurrencyConflictError, NotFoundError } from "../src/errors.js";
import { createDb, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import type { UserRow, WorkspaceRow } from "../src/index.js";

/**
 * DEEPEN-01 — real, canonical Hypothesis persistence. Mirrors the
 * existing Requirement repository tests' exact shape and discipline
 * (`repositories.test.ts`'s Requirement section) — the same real
 * guarantees (Need-scoped, versioned, cascade-deleted with the owning
 * Need) proven for a genuinely new table, not assumed from the
 * Requirement table's own tests.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspace: WorkspaceRow;
let user: UserRow;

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
  user = seeded.user;
});

afterEach(async () => {
  await resetDatabase(dbHandle.db);
});

describe("HypothesisRepository", () => {
  it("creates a real Hypothesis scoped to a Need, defaulting to ACTIVE/NORMAL materiality/empty evidenceRefs", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "Diagnose the slowdown", status: "UNDERSTANDING" });

    const hypothesis = await repos.hypotheses.create({
      needId: need.id,
      statement: "The new analytics widget caused the slowdown",
      confidence: 0.4,
      provenance: "R proposed this from the original Signal",
    });

    expect(hypothesis.needId).toBe(need.id);
    expect(hypothesis.status).toBe("ACTIVE");
    expect(hypothesis.materiality).toBe("NORMAL");
    expect(hypothesis.evidenceRefs).toEqual([]);
    expect(hypothesis.confidence).toBe(0.4);
    expect(hypothesis.stateVersion).toBe(0);
  });

  it("persists a real, explicit materiality and initial evidenceRefs when supplied", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "x", status: "UNDERSTANDING" });
    const evidenceId = "11111111-1111-4111-8111-111111111111";

    const hypothesis = await repos.hypotheses.create({
      needId: need.id,
      statement: "y",
      confidence: 0.7,
      provenance: "user stated this directly",
      materiality: "CRITICAL",
      evidenceRefs: [evidenceId],
    });

    expect(hypothesis.materiality).toBe("CRITICAL");
    expect(hypothesis.evidenceRefs).toEqual([evidenceId]);
  });

  it("updateWithVersion bumps stateVersion and rejects a stale expectedVersion", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "x", status: "UNDERSTANDING" });
    const hypothesis = await repos.hypotheses.create({ needId: need.id, statement: "y", confidence: 0.5, provenance: "z" });

    const updated = await repos.hypotheses.updateWithVersion(hypothesis.id, hypothesis.stateVersion, { confidence: 0.8, status: "SUPPORTED" });
    expect(updated.confidence).toBe(0.8);
    expect(updated.status).toBe("SUPPORTED");
    expect(updated.stateVersion).toBe(hypothesis.stateVersion + 1);

    await expect(repos.hypotheses.updateWithVersion(hypothesis.id, hypothesis.stateVersion, { confidence: 0.1 })).rejects.toThrow(ConcurrencyConflictError);
  });

  it("updateWithVersion throws NotFoundError for a Hypothesis that does not exist", async () => {
    await expect(repos.hypotheses.updateWithVersion("00000000-0000-4000-8000-000000000000", 0, { confidence: 0.5 })).rejects.toThrow(NotFoundError);
  });

  it("listByNeed returns only real Hypotheses scoped to that exact Need", async () => {
    const needA = await repos.needs.create({ workspaceId: workspace.id, title: "A", status: "UNDERSTANDING" });
    const needB = await repos.needs.create({ workspaceId: workspace.id, title: "B", status: "UNDERSTANDING" });
    await repos.hypotheses.create({ needId: needA.id, statement: "for A", confidence: 0.5, provenance: "x" });
    await repos.hypotheses.create({ needId: needB.id, statement: "for B", confidence: 0.5, provenance: "x" });

    const listed = await repos.hypotheses.listByNeed(needA.id);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.statement).toBe("for A");
  });

  it("cascade-deletes real Hypotheses when the owning Need is deleted", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "x", status: "UNDERSTANDING" });
    const hypothesis = await repos.hypotheses.create({ needId: need.id, statement: "y", confidence: 0.5, provenance: "z" });

    await repos.needs.delete(need.id);

    expect(await repos.hypotheses.getById(hypothesis.id)).toBeNull();
  });

  it("real self-referencing supersedesId links a new Hypothesis to the one it replaces", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "x", status: "UNDERSTANDING" });
    const original = await repos.hypotheses.create({ needId: need.id, statement: "original theory", confidence: 0.4, provenance: "R" });

    const replacement = await repos.hypotheses.create({
      needId: need.id,
      statement: "a better theory, given new Evidence",
      confidence: 0.6,
      provenance: "R, superseding the original theory",
      supersedesId: original.id,
    });

    expect(replacement.supersedesId).toBe(original.id);
  });

  it("rejects a supersedesId that does not name a real, existing Hypothesis (real FK, not a soft reference)", async () => {
    const need = await repos.needs.create({ workspaceId: workspace.id, title: "x", status: "UNDERSTANDING" });

    await expect(
      repos.hypotheses.create({
        needId: need.id,
        statement: "y",
        confidence: 0.5,
        provenance: "z",
        supersedesId: "00000000-0000-4000-8000-000000000000",
      }),
    ).rejects.toThrow();
  });
});
