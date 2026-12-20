import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { R_PROPOSAL_EVENT, R_REDUCER_RESULT_EVENT, formInitialRequirements } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * REQUIREMENT FORMATION STABILITY (runtime): the reducer collapses only ENTAILED duplicates, and a Need with no Requirements is never left silently empty.
 * Scripted provider; the evidence these pin came from governed NeedBench runs of a live model (LNB-03).
 */
let dbHandle: { db: Db; sql: postgres.Sql }; let repos: Repositories; let workspaceId: string;
beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { workspaceId = (await seedWorkspace(dbHandle.sql)).workspaceId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

const und = (over: Record<string, unknown> = {}) => JSON.stringify({ kind: "UNDERSTANDING", summary: "s", hypotheses: [], assumptions: [], unknowns: [], requirementProposals: [], causalLinks: [], decisionRelevantUncertainties: [], informationQuestions: [], demandProposals: [], ...over });
const rq = (...d: string[]) => d.map((description) => ({ kind: "REQUIREMENT_PROPOSAL", description }));
const scripted = (responses: string[]): ReasoningProvider & { calls: number } => {
  const p = { name: "stub", calls: 0, async reason() { return { content: responses[Math.min(p.calls++, responses.length - 1)]! }; } };
  return p;
};
const mkNeed = (title: string) => repos.needs.create({ workspaceId, title, status: "UNDERSTANDING" });
const events = async (type: string) => (await repos.events.listByWorkspace(workspaceId)).filter((e) => e.type === type);
const form = (p: ReasoningProvider, needId: string) => formInitialRequirements({ needs: repos.needs, requirements: repos.requirements, reasoningProvider: p, providerInvocations: repos.providerInvocations, trace: { events: repos.events }, decisionSink: repos.decisionQueue }, needId);

describe("reducer: only entailed duplicates collapse", () => {
  it("LNB-03 regression — 'accessible to the testers' and 'documentation available to the testers' are two Requirements (the old rule merged them)", async () => {
    const need = await mkNeed("Backend API ready for five trusted testers");
    const out = await form(scripted([und({ requirementProposals: rq("The backend API is accessible to the five trusted testers.", "Documentation or usage instructions for the backend API are available to the five trusted testers.") })]), need.id);
    expect(out.formed.map((r) => r.description)).toEqual(["The backend API is accessible to the five trusted testers.", "Documentation or usage instructions for the backend API are available to the five trusted testers."]);
    expect(((await events(R_REDUCER_RESULT_EVENT))[0]!.payload as { collapsedNearDuplicates: number }).collapsedNearDuplicates).toBe(0);
  });

  it("an article-only rewording is still the same Requirement (first wording kept, collapse recorded)", async () => {
    const need = await mkNeed("Get the backend ready");
    const out = await form(scripted([und({ requirementProposals: rq("The authentication flow works for testers", "The authentication flow works for the testers", "Rate limiting is configured for the API") })]), need.id);
    expect(out.formed.map((r) => r.description)).toEqual(["The authentication flow works for testers", "Rate limiting is configured for the API"]);
    expect(((await events(R_REDUCER_RESULT_EVENT))[0]!.payload as { collapsedNearDuplicates: number }).collapsedNearDuplicates).toBe(1);
  });
});

describe("a Need with no Requirements is never left silently empty", () => {
  const SILENT = und({});
  const CLARIFICATION = "What must become true for this to be complete?";

  it("if the model stays silent, no Requirement is invented, an explicit unknown is recorded, and the person is asked ONE real question", async () => {
    const need = await mkNeed("Make sure the five testers can sign in");
    const out = await form(scripted([SILENT]), need.id);
    expect(out.formed).toEqual([]);
    expect(out.clarificationAsked).toBe(true);
    const decisions = await repos.decisionQueue.listByNeed(need.id);
    expect(decisions.map((d) => d.summary)).toEqual([CLARIFICATION]);
    expect(await repos.requirements.listByNeed(need.id)).toEqual([]);
    const reducer = (await events(R_REDUCER_RESULT_EVENT))[0]!.payload as { reason?: string; formedRequirementIds: string[] };
    expect(reducer.reason).toBe("CLARIFICATION_REQUESTED");
    const proposals = await events(R_PROPOSAL_EVENT); // attempt 0 and correction 1 (sent back), then the final attempt (correction 2), which carries the fail-safe finding — never a fourth
    expect(proposals).toHaveLength(3);
    const findings = (proposals.at(-1)!.payload as { realityContractFindings?: { code: string }[] }).realityContractFindings ?? [];
    expect(findings.map((f) => f.code)).toContain("SILENT_EMPTY_UNKNOWN_ADDED");
  });

  it("running it again does not pile up a second open question", async () => {
    const need = await mkNeed("Make sure the five testers can sign in");
    await form(scripted([SILENT]), need.id);
    await form(scripted([SILENT]), need.id);
    expect((await repos.decisionQueue.listByNeed(need.id)).filter((d) => d.status === "PENDING")).toHaveLength(1);
  });

  it("a silent first answer is sent back once; the corrected answer forms the Requirement and asks nothing", async () => {
    const need = await mkNeed("Make sure the five testers can sign in");
    const p = scripted([SILENT, und({ requirementProposals: rq("The five trusted testers can sign in to the build."), unknowns: [{ kind: "UNKNOWN", question: "How will the testers authenticate?" }] })]);
    const out = await form(p, need.id);
    expect(p.calls).toBe(2);
    expect(out.formed.map((r) => r.description)).toEqual(["The five trusted testers can sign in to the build."]);
    expect(await repos.decisionQueue.listByNeed(need.id)).toEqual([]);
  });

  it("an honest unknown from the model is respected as-is (no guard finding, no extra question beyond its own)", async () => {
    const need = await mkNeed("Let's do the thing we discussed about the users");
    const out = await form(scripted([und({ unknowns: [{ kind: "UNKNOWN", question: "What was discussed about the users?" }] })]), need.id);
    expect(out.formed).toEqual([]);
    expect((await repos.decisionQueue.listByNeed(need.id)).map((d) => d.summary)).toEqual(["What was discussed about the users?"]);
    const findings = ((await events(R_PROPOSAL_EVENT))[0]!.payload as { realityContractFindings?: unknown[] }).realityContractFindings ?? [];
    expect(findings).toEqual([]);
  });
});
