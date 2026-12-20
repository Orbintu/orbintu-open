import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { toProjectContextCandidates } from "../src/index.js";

const WORKSPACE = randomUUID();

function model(overrides: Partial<Parameters<typeof toProjectContextCandidates>[0]> = {}) {
  return {
    workspaceId: WORKSPACE,
    currentState: [],
    conventions: [],
    openLoops: [],
    ...overrides,
  };
}

describe("toProjectContextCandidates", () => {
  it("produces one candidate per world fact, never one blob for the whole Project", () => {
    const factA = { id: randomUUID(), statement: "Project uses PostgreSQL", observedAt: new Date().toISOString() };
    const factB = { id: randomUUID(), statement: "Deployed on Vercel", observedAt: new Date().toISOString() };
    const candidates = toProjectContextCandidates(model({ currentState: [factA, factB] }));

    expect(candidates).toHaveLength(2);
    expect(candidates.map((c) => c.refId).sort()).toEqual([factA.id, factB.id].sort());
    expect(candidates.every((c) => c.type === "PROJECT")).toBe(true);
    expect(candidates.every((c) => c.relations.sameProject)).toBe(true);
  });

  it("includes conventions as separate candidates from facts", () => {
    const convention = { id: randomUUID(), statement: "Use migrations for schema changes", createdAt: new Date().toISOString() };
    const candidates = toProjectContextCandidates(model({ conventions: [convention] }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.title).toBe("Use migrations for schema changes");
  });

  it("excludes a resolved open loop", () => {
    const resolved = { id: randomUUID(), description: "Waiting on legal review", openedAt: new Date().toISOString(), resolvedAt: new Date().toISOString() };
    const open = { id: randomUUID(), description: "Waiting on hosting provider", openedAt: new Date().toISOString() };
    const candidates = toProjectContextCandidates(model({ openLoops: [resolved, open] }));
    expect(candidates.map((c) => c.refId)).toEqual([open.id]);
  });

  it("marks explicitly-referenced facts via isExplicitReference, without inventing new relations", () => {
    const fact = { id: randomUUID(), statement: "Project uses PostgreSQL", observedAt: new Date().toISOString() };
    const candidates = toProjectContextCandidates(model({ currentState: [fact] }), { explicitRefIds: [fact.id] });
    expect(candidates[0]!.relations.isExplicitReference).toBe(true);
  });
});
