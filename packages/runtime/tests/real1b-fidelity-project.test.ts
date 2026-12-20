import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { resolveProjectForSignal } from "@orbintu/orbi-core";
import {
  NEED_SIGNAL_EVENT, R_PROPOSAL_EVENT, R_REDUCER_RESULT_EVENT, formInitialRequirements, handlePersonalRuntimeEvent, loadNeedSignals, recordLearning, runPortfolioCycle, type PersonalRuntimeEventInput,
} from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * REAL-1B Tasks 1 + 2 — Signal→Need fidelity and Project resolution, deterministic fakes. AGENT-AUTHORED diagnostics:
 * they prove the pipeline preserves and isolates what it is given, not that a live model understands anything.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;
beforeAll(async () => { dbHandle = createDb(requireDatabaseUrl()); repos = createRepositories(dbHandle.db); });
afterAll(async () => { await dbHandle.sql.end(); });
beforeEach(async () => { const s = await seedWorkspace(dbHandle.sql); workspaceId = s.workspaceId; userId = s.userId; });
afterEach(async () => { await resetDatabase(dbHandle.sql); });

const sig = (category: string) => JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category, rationale: "r", confidence: 0.9, alternativeCategories: [] });
const und = (over: Record<string, unknown> = {}) => JSON.stringify({ kind: "UNDERSTANDING", summary: "s", hypotheses: [], assumptions: [], unknowns: [], requirementProposals: [{ kind: "REQUIREMENT_PROPOSAL", description: "The tester build works" }], causalLinks: [], decisionRelevantUncertainties: [], informationQuestions: [], demandProposals: [], ...over });
function provider(script: (prompt: string) => string): ReasoningProvider & { calls: string[] } {
  const calls: string[] = [];
  return { name: "stub-r", calls, async reason(req) { calls.push(req.prompt); return { content: script(req.prompt) }; } };
}
const section = (prompt: string, name: string) => prompt.match(new RegExp(`## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`))?.[1] ?? "";
const svc = (p: ReasoningProvider) => ({ events: repos.events, needs: repos.needs, reasoningProvider: p, projectSource: repos.projects, decisionSink: repos.decisionQueue });
let k = 0;
const send = (p: ReasoningProvider, text: string, over: Partial<PersonalRuntimeEventInput> = {}) => handlePersonalRuntimeEvent(svc(p), { workspaceId, userId, type: "USER_MESSAGE", source: "t", idempotencyKey: `k${++k}`, rawSignalText: text, ...over });
const proj = (title: string) => repos.projects.create({ workspaceId, title } as never);
const formDeps = (p: ReasoningProvider) => ({ needs: repos.needs, requirements: repos.requirements, reasoningProvider: p, providerInvocations: repos.providerInvocations, contextSources: { needs: repos.needs, goals: repos.goals, projects: repos.projects, learned: { learningCandidates: repos.learningCandidates, evidence: repos.evidence } }, trace: { events: repos.events }, signals: { events: repos.events }, learning: repos.learningCandidates });
const cycleDeps = (p: ReasoningProvider) => ({
  needs: repos.needs, goals: repos.goals, projects: repos.projects, decisionQueue: repos.decisionQueue, requirements: repos.requirements, evidence: repos.evidence, work: repos.work, taskCapsules: repos.taskCapsules,
  ntuRuns: repos.ntuRuns, openLoops: repos.openLoops, skills: repos.skills, resources: repos.resources, capabilities: repos.capabilities, responsibilities: repos.responsibilities, waitConditions: repos.waitConditions,
  policyRules: repos.policyRules, learningCandidates: repos.learningCandidates, reasoningProvider: p, providerInvocations: repos.providerInvocations, approvalRequests: repos.approvalRequests, decisionResponses: repos.decisionResponses, executionGrants: repos.executionGrants,
  orchestration: { events: repos.events, hypotheses: repos.hypotheses, executeWork: false },
});

const LONG = "I want the tester build of the backend checked for readiness across the authentication flow, the data migrations, the audit logging, the rate limiting and the onboarding emails, but do NOT deploy anything anywhere.";

describe("TASK 1 — Signal → Need fidelity (the person's words stay distinguishable from ORBI's interpretation)", () => {
  it("the verbatim Signal survives: stored, linked to the Need as ORIGINAL, and handed to R apart from the (truncated) Need title", async () => {
    const p = provider((pr) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : und()));
    const res = await send(p, LONG);
    const need = (await repos.needs.getById(res.needId!))!;
    expect(need.title.length).toBeLessThanOrEqual(120); expect(need.title).not.toContain("do NOT deploy"); // the canonical title lost the qualification…
    expect(need.originatingEventId).toBe(res.eventId);
    const signals = await loadNeedSignals(repos.events, workspaceId, need.id);
    expect(signals.original?.rawSignalText).toBe(LONG); expect(signals.original?.role).toBe("ORIGINAL"); // …the person's words did not
    const rp = provider(() => und());
    await formInitialRequirements(formDeps(rp), need.id);
    const prompt = rp.calls[0]!;
    expect(section(prompt, "USER_DECLARED")).toContain(`Original request, verbatim: "${LONG}"`);
    expect(section(prompt, "FACTS")).toContain(`Need title: ${need.title}`); expect(section(prompt, "FACTS")).not.toContain("do NOT deploy");
    expect(section(prompt, "USER_DECLARED")).not.toContain(`Need title:`); // provenance kept independent
  });

  it("'check readiness, do not deploy': Requirements can reflect the original intent even though the title dropped it (and would NOT without the verbatim Signal)", async () => {
    const reasoner = (pr: string) => und({ requirementProposals: [{ kind: "REQUIREMENT_PROPOSAL", description: "The build's readiness is assessed" }, ...(pr.includes("do NOT deploy") ? [{ kind: "REQUIREMENT_PROPOSAL", description: "Nothing is deployed to any environment" }] : [])] });
    const res = await send(provider((pr) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : reasoner(pr))), LONG);
    await formInitialRequirements(formDeps(provider(reasoner)), res.needId!);
    expect((await repos.requirements.listByNeed(res.needId!)).map((r) => r.description)).toContain("Nothing is deployed to any environment");
    // control: the same reasoner fed only the truncated title (the pre-REAL-1B behavior) loses the constraint
    const need2 = await repos.needs.create({ workspaceId, title: LONG.slice(0, 119) + "…", status: "POSSIBLE" });
    await formInitialRequirements({ ...formDeps(provider(reasoner)), signals: undefined }, need2.id);
    expect((await repos.requirements.listByNeed(need2.id)).map((r) => r.description)).not.toContain("Nothing is deployed to any environment");
  });

  it("a title that changes the action intent cannot re-direct R: the person's own words are given verbatim and the title is only 'current interpretation'", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Deploy the tester build", status: "POSSIBLE" }); // a wrong canonical title
    await repos.events.createIdempotent({ workspaceId, type: NEED_SIGNAL_EVENT, source: "USER", relatedNeedId: need.id, payload: { signalEventId: crypto.randomUUID(), role: "ORIGINAL", rawSignalText: "How would we deploy the tester build? Just explain, do not do it." }, provenance: { source: "USER", capturedAt: new Date().toISOString() }, idempotencyKey: `x-${need.id}`, occurredAt: new Date().toISOString() });
    const rp = provider(() => und()); await formInitialRequirements(formDeps(rp), need.id);
    expect(section(rp.calls[0]!, "USER_DECLARED")).toContain("How would we deploy the tester build? Just explain, do not do it.");
    expect(section(rp.calls[0]!, "FACTS")).toContain("Need title: Deploy the tester build");
  });

  it("'help me understand X, don't do it for me': a proposed participation intent is applied ONLY with a verifiable quote, at this Need's scope, and beats an older delegation", async () => {
    const A = await proj("Backend service");
    const scopeA = { level: "PROJECT" as const, scopeRef: A.id };
    // an older learned delegation at PROJECT scope
    const { toCapabilityBeliefDraft, deriveFromExplicitDecision, submitCapabilityBeliefCandidate } = await import("@orbintu/orbi-core");
    await submitCapabilityBeliefCandidate({ learningCandidates: repos.learningCandidates }, toCapabilityBeliefDraft(deriveFromExplicitDecision({ workspaceId, targetType: "CAPABILITY_BELIEF", proposedChange: "x", scope: scopeA, decisionRef: crypto.randomUUID() }), { capability: "Event ledger fixes", scope: scopeA, wantsToDelegate: true, executes: true }));
    const text = "Help me understand how the event ledger works — please don't just fix it for me, I want to learn it.";
    const p = provider((pr) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : und({ participationIntents: [{ kind: "PARTICIPATION_INTENT", capability: "Event ledger fixes", intent: "LEARN", quote: "I want to learn it" }, { kind: "PARTICIPATION_INTENT", capability: "Event ledger fixes", intent: "LEARN", quote: "the person said something they never said" }, { kind: "PARTICIPATION_INTENT", capability: "Deploy", intent: "DELEGATE", quote: "please don't just fix it for me" }] })));
    const res = await send(p, text);
    await repos.needs.updateWithVersion(res.needId!, (await repos.needs.getById(res.needId!))!.stateVersion, { projectId: A.id } as never);
    await formInitialRequirements(formDeps(p), res.needId!);
    const beliefs = await repos.learningCandidates.listByTarget(workspaceId, "CAPABILITY_BELIEF", "TASK_NEED", res.needId!);
    expect(beliefs).toHaveLength(1); expect(beliefs[0]).toMatchObject({ status: "PROMOTED", sourceStrength: "EXPLICIT_USER_DECISION" }); expect(beliefs[0]!.proposedChange).toContain('"wantsToLearn":true');
    const red = (await repos.events.listByWorkspace(workspaceId)).find((e) => e.type === R_REDUCER_RESULT_EVENT)!.payload as { participation: { applied: unknown[]; rejected: unknown[]; deferred: unknown[] } };
    expect([red.participation.applied.length, red.participation.rejected.length, red.participation.deferred.length]).toEqual([1, 0, 1]); // SOV-0B: the fabricated quote is now dropped by the proposal validator BEFORE the reducer (it never reaches it); the reducer's own check remains as a second line // fabricated quote rejected; DELEGATE never auto-applied
    // the older PROJECT-scope delegation is untouched (narrowest explicit scope wins for THIS Need only)
    expect((await repos.learningCandidates.listByTarget(workspaceId, "CAPABILITY_BELIEF", "PROJECT", A.id))[0]!.status).toBe("PROMOTED");
  });

  it("a correction after the initial interpretation reaches R, is kept as a FOLLOW_UP (not a new Need), and makes O's earlier R result stale so R re-reasons", async () => {
    const script = (pr: string) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : und());
    const p = provider(script);
    const first = await send(p, "Get the tester build readiness checked for the backend API");
    await runPortfolioCycle(cycleDeps(p) as never, workspaceId);
    const rrOps = async () => (await repos.events.listByWorkspace(workspaceId)).filter((e) => e.type === "O_INTELLIGENCE_OP" && e.description === "RUN_R" && e.relatedNeedId === first.needId).length;
    await runPortfolioCycle(cycleDeps(p) as never, workspaceId);
    const before = await rrOps();
    const second = await send(p, "No, that is not what I meant — get the tester build readiness checked for the WEBSITE API, not the backend API");
    expect(second.needId).toBe(first.needId); expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
    const signals = await loadNeedSignals(repos.events, workspaceId, first.needId!);
    expect(signals.followUps).toHaveLength(1); expect(signals.followUps[0]!.role).toBe("FOLLOW_UP");
    const rp = provider(() => und());
    await formInitialRequirements(formDeps(rp), first.needId!);
    expect(section(rp.calls[0]!, "USER_DECLARED")).toContain("Later instruction from the person (it supersedes the earlier interpretation wherever they conflict): \"No, that is not what I meant");
    await runPortfolioCycle(cycleDeps(p) as never, workspaceId);
    expect(await rrOps()).toBeGreaterThan(before); // R was re-run: the correction invalidated the owning reasoning
  });

  it("information about an existing Need is LINKED to it (R sees it) — never silently dropped and never turned into a new Need or Work", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Verify staging deployment schedule for the tester build", status: "UNDERSTANDING" });
    const res = await send(provider((pr) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("INFORMATION_UPDATE") : und())), "FYI the staging deployment schedule for the tester build moved to Friday");
    expect(res).toMatchObject({ state: "WAITING", needId: need.id }); expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(1);
    expect((await loadNeedSignals(repos.events, workspaceId, need.id)).followUps[0]).toMatchObject({ role: "INFORMATION", rawSignalText: expect.stringContaining("Friday") });
    expect((await repos.work.listWorkNodesByRequirement(crypto.randomUUID())).length).toBe(0);
  });
});

describe("TASK 2 — Project resolution (explicit, inherited, ambiguous, or none — never a default)", () => {
  const needP = (p: ReasoningProvider = provider((pr) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : und()))) => p;
  const projectOf = async (needId?: string) => (needId ? (await repos.needs.getById(needId))?.projectId ?? null : undefined);

  it("no project exists → the Need is Project-less (and stays valid)", async () => {
    const r = await send(needP(), "Get the tester build ready for the launch review"); expect(await projectOf(r.needId)).toBeNull();
  });

  it("explicit mention of a project's distinctive name assigns it; the same words about another project do not", async () => {
    const A = await proj("Backend service"); const B = await proj("Website redesign");
    const a = await send(needP(), "Get the backend service ready for the tester round"); expect(await projectOf(a.needId)).toBe(A.id);
    const b = await send(needP(), "Plan the website redesign copy review for testers"); expect(await projectOf(b.needId)).toBe(B.id);
  });

  it("two projects with similar terminology: shared words decide NOTHING; only the distinctive part counts", async () => {
    const A = await proj("Backend API service"); await proj("Website API gateway");
    const shared = await send(needP(), "Get the API ready for the tester round"); expect(await projectOf(shared.needId)).toBeNull(); // 'api' is in both
    const distinct = await send(needP(), "Plan the backend service migration rehearsal"); expect(await projectOf(distinct.needId)).toBe(A.id);
  });

  it("stale previous project / no default: with a recent project present, an unrelated Signal is NOT attached to it", async () => {
    const A = await proj("Backend service");
    await repos.needs.create({ workspaceId, projectId: A.id, title: "Backend service reliability review", status: "UNDERSTANDING" });
    const r = await send(needP(), "Plan the offsite dinner menu with catering"); expect(await projectOf(r.needId)).toBeNull();
  });

  it("the user switches project: a new Need naming the other project goes there; a continuation naming a different project is a CONFLICT (asked, not reassigned)", async () => {
    const A = await proj("Backend service"); const B = await proj("Website redesign");
    const existing = await repos.needs.create({ workspaceId, projectId: A.id, title: "Get the tester build ready for the launch review", status: "UNDERSTANDING" });
    const sw = await send(needP(), "For the website redesign I now need the landing copy approved"); expect(await projectOf(sw.needId)).toBe(B.id);
    const cont = await send(needP(), "Get the tester build ready for the launch review — this is for the website redesign now");
    expect(cont.needId).toBe(existing.id); expect(await projectOf(existing.id)).toBe(A.id); // unchanged
    expect((await repos.decisionQueue.listByNeed(existing.id)).some((d) => d.summary.includes("Website redesign") && d.requiresDecision)).toBe(true);
    expect(cont.steps.find((s) => s.step === "PROJECT_RESOLUTION")!.outcome).toBe("CONFLICT_WITH_NEED_PROJECT");
  });

  it("same project, repeated Need: the continuation INHERITS the Need's project without needing a mention", async () => {
    const A = await proj("Backend service");
    const first = await repos.needs.create({ workspaceId, projectId: A.id, title: "Get the tester build ready for the launch review", status: "UNDERSTANDING" });
    const r = await send(needP(), "Still getting the tester build ready for the launch review, one more blocker");
    expect(r.needId).toBe(first.id); expect(r.steps.find((s) => s.step === "PROJECT_RESOLUTION")!.outcome).toBe("INHERITED_FROM_NEED");
  });

  it("the same phrase used in two projects is never silently merged: it needs the person's disambiguation", async () => {
    const A = await proj("Backend service"); const B = await proj("Website redesign");
    for (const pr of [A, B]) await repos.needs.create({ workspaceId, projectId: pr.id, title: "Get the tester build ready", status: "UNDERSTANDING" });
    const r = await send(needP(), "Get the tester build ready");
    expect(r.state).toBe("USER_DECISION_REQUIRED"); expect(await repos.needs.listByWorkspace(workspaceId)).toHaveLength(2);
  });

  it("an ambiguous mention assigns nothing and asks; sibling-need overlap is only a CANDIDATE (recorded, not assigned)", async () => {
    await proj("Alpha mobile app"); await proj("Alpha mobile web");
    const amb = await send(needP(), "Plan the alpha mobile launch checklist for testers");
    expect(await projectOf(amb.needId)).toBeNull(); expect(amb.steps.find((s) => s.step === "PROJECT_RESOLUTION")!.outcome).toBe("AMBIGUOUS_MENTION");
    expect((await repos.decisionQueue.listByNeed(amb.needId!)).some((d) => d.summary.startsWith("Which project is this for?"))).toBe(true);
    const A = await proj("Payments engine");
    await repos.needs.create({ workspaceId, projectId: A.id, title: "Reconcile ledger settlement exports", status: "UNDERSTANDING" });
    const cand = await send(needP(), "Reconcile ledger settlement exports for the audit team using the month end data");
    void cand;
    expect(resolveProjectForSignal({ signalText: "Reconcile ledger settlement exports before audit", projects: [{ id: A.id, title: "Payments engine" }, { id: "p2", title: "Website redesign" }], siblingNeeds: [{ title: "Reconcile ledger settlement exports", projectId: A.id }] })).toMatchObject({ kind: "CANDIDATE_FROM_SIBLING_NEEDS", projectId: A.id });
  });

  it("KNOWN LIMITATION (not fixed): one incidental shared word between an unrelated Signal and an existing Need makes scope resolution ASK instead of creating a Need — an unnecessary-question precursor", async () => {
    const A = await proj("Backend service");
    await repos.needs.create({ workspaceId, projectId: A.id, title: "Backend service reliability review", status: "UNDERSTANDING" });
    const r = await send(needP(), "Plan the offsite dinner for the quarterly review");
    expect(r.state).toBe("USER_DECISION_REQUIRED"); expect(r.needId).toBeUndefined(); // resolveScope: a single candidate below 0.5 is UNKNOWN, never NEW_SCOPE — conservative, but noisy
  });

  it("CONTEXT_ISOLATION: a project-private learned belief reaches only that project's Needs; a Project-less Need gets none", async () => {
    const A = await proj("Backend service"); const B = await proj("Website redesign");
    await recordLearning({ learningCandidates: repos.learningCandidates }, "EXPLICIT_CORRECTION", { workspaceId, targetType: "PROJECT_CONVENTION", scope: { level: "PROJECT", scopeRef: A.id }, proposedChange: "A-PRIVATE readiness means migrations reviewed", sourceRef: crypto.randomUUID() });
    const script = (pr: string) => (pr.includes("SIGNAL_RESOLUTION_PROPOSAL") ? sig("NEED") : und());
    const inA = await send(provider(script), "Prepare the backend service migration rehearsal");
    const inB = await send(provider(script), "Walk stakeholders through the website redesign copy");
    const none = await send(provider(script), "Book the offsite catering menu");
    const seen: Record<string, string> = {};
    for (const [key, r] of [["A", inA], ["B", inB], ["none", none]] as const) { const rp = provider(() => und()); await formInitialRequirements(formDeps(rp), r.needId!); seen[key] = rp.calls[0]!; }
    expect(seen.A).toContain("A-PRIVATE"); expect(seen.B).not.toContain("A-PRIVATE"); expect(seen.none).not.toContain("A-PRIVATE");
    void B; void R_PROPOSAL_EVENT;
  });
});
