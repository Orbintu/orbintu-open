import { randomUUID } from "node:crypto";
import type { ExecutionGrantRepository, GoalRepository, LearningCandidateRepository, NeedRepository, NeedRow, ProjectRepository, RequirementRepository, TaskCapsuleRepository, WorkRepository } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { isLiveProviderName } from "@orbintu/orbi-core";
import {
  DEFAULT_PROVENANCE,
  LIVE_NEEDBENCH_V1,
  createStructuredReasoningPort,
  deriveFromExplicitDecision,
  runMechanicalChecks,
  submitCapabilityBeliefCandidate,
  toCapabilityBeliefDraft,
  type BundleItem,
  type LiveNeedBenchCase,
  type RunProvenance,
} from "@orbintu/orbi-core";
import { activateNeedContextDetailed } from "./context-activation.js";
import { handlePersonalRuntimeEvent } from "./handle.js";
import { recordLearning } from "./learning-compounding.js";
import { R_PROPOSAL_EVENT, R_REDUCER_RESULT_EVENT, persistReducerResult, persistRTrace } from "./r-trace.js";
import { recordRealityRun, type RealityDeps } from "./reality.js";
import { formInitialRequirements } from "./requirement-formation.js";

/**
 * REAL-1 — runs LiveNeedBench cases through the PRODUCTION semantic path
 * (Signal resolution → scope → reconcile → activated context → the
 * structured R port → the existing reducers), records every provider
 * attempt append-only, and records each case as a Reality run whose
 * provenance is verified against persisted invocations. With a fake
 * provider the same code proves the harness; with a real credential it
 * produces R1 evidence. A run whose provider did not actually answer can
 * NEVER claim LIVE_PROVIDER: its semantics provenance is FIXTURE.
 */
export interface LiveNeedBenchDeps extends RealityDeps {
  needs: NeedRepository;
  projects: Pick<ProjectRepository, "create" | "listByWorkspace">;
  goals: Pick<GoalRepository, "listByWorkspace">;
  requirements: RequirementRepository;
  learningCandidates: LearningCandidateRepository;
  work: Pick<WorkRepository, "listWorkNodesByRequirement">;
  taskCapsules: Pick<TaskCapsuleRepository, "listByNeed">;
  executionGrants: Pick<ExecutionGrantRepository, "listByNeed">;
}

export interface LiveNeedBenchRunOptions {
  workspaceId: string;
  userId: string;
  runId?: string;
  /** What the caller says the provider is: used only to label the run; live status is still verified against invocations. */
  claimLive: boolean;
  environmentClass?: "TEST_DB" | "LOCAL_DOGFOOD" | "STAGING" | "PRODUCTION";
}

async function applySetup(deps: LiveNeedBenchDeps, kase: LiveNeedBenchCase, o: LiveNeedBenchRunOptions) {
  const projects = new Map<string, string>();
  for (const p of kase.setup.projects) projects.set(p.key, (await deps.projects.create({ workspaceId: o.workspaceId, title: p.title } as never)).id);
  const needs = new Map<string, NeedRow>();
  for (const n of kase.setup.needs ?? []) needs.set(n.key, await deps.needs.create({ workspaceId: o.workspaceId, projectId: n.project ? projects.get(n.project) : undefined, title: n.title, status: n.status ?? "UNDERSTANDING" }));
  const ref = () => randomUUID();
  for (const l of kase.setup.learned ?? []) await recordLearning({ learningCandidates: deps.learningCandidates }, "EXPLICIT_CORRECTION", { workspaceId: o.workspaceId, targetType: l.targetType, scope: { level: "PROJECT", scopeRef: projects.get(l.project) }, proposedChange: l.text, sourceRef: ref() });
  for (const b of kase.setup.beliefs ?? []) {
    const scope = { level: "PROJECT" as const, scopeRef: projects.get(b.project) };
    const draft = toCapabilityBeliefDraft(deriveFromExplicitDecision({ workspaceId: o.workspaceId, targetType: "CAPABILITY_BELIEF", proposedChange: "x", scope, decisionRef: ref() }), { capability: b.capability, scope, wantsToLearn: b.wantsToLearn, wantsToDelegate: b.wantsToDelegate, executes: b.wantsToDelegate ? true : undefined });
    await submitCapabilityBeliefCandidate({ learningCandidates: deps.learningCandidates }, draft);
  }
  return { projects, needs };
}

export async function runLiveNeedBenchCase(deps: LiveNeedBenchDeps, provider: ReasoningProvider, kase: LiveNeedBenchCase, o: LiveNeedBenchRunOptions): Promise<{ item: BundleItem; runId: string; needId?: string; recorded: { countsAsRealRun: boolean; violations: readonly string[] }; resolution: { state: string; handledNeedId: string | null; reason: string | null; steps: { step: string; outcome: string }[] } }> {
  const runId = o.runId ?? `${kase.id}-${randomUUID().slice(0, 8)}`;
  const started = new Date().toISOString();
  const { projects, needs } = await applySetup(deps, kase, o);
  const contextProjectId = kase.expect.contextProject ? projects.get(kase.expect.contextProject) : undefined;

  // 1. The production Signal path (signal resolution -> scope -> reconcile -> Need create/reuse).
  const handled = await handlePersonalRuntimeEvent({ events: deps.events, needs: deps.needs, providerInvocations: deps.providerInvocations as never, reasoningProvider: provider }, { workspaceId: o.workspaceId, userId: o.userId, type: "USER_MESSAGE", source: "live-needbench", idempotencyKey: randomUUID(), rawSignalText: kase.signal });
  const signalStep = handled.steps.find((s) => s.step === "SIGNAL_RESOLUTION")?.outcome ?? "n/a";
  let need: NeedRow | undefined = handled.needId ? (await deps.needs.getById(handled.needId)) ?? undefined : undefined;
  // A Signal-created Need has no Project in production today; the harness places it in the case's context project (the person choosing the project) so project context can be exercised. Documented as a finding.
  if (need && !need.projectId && contextProjectId) need = await deps.needs.updateWithVersion(need.id, need.stateVersion, { projectId: contextProjectId } as never);
  const related = kase.expect.relatedNeed ? needs.get(kase.expect.relatedNeed) : undefined;

  // 2. The structured R path (production port, context activation, trace persistence).
  let reducer = handled.state === "FAILED_RECOVERABLY" ? "PROVIDER_FAILURE_BEFORE_NEED (recoverable; nothing created)" : `no Need was created or reused (state ${handled.state})`;
  let formedIds: string[] = [];
  if (need) {
    const traceEvents = { events: deps.events };
    const existing = await deps.requirements.listByNeed(need.id);
    if (existing.length === 0) {
      const formed = await formInitialRequirements({ needs: deps.needs, requirements: deps.requirements, reasoningProvider: provider, providerInvocations: deps.providerInvocations as never, contextSources: { needs: deps.needs, goals: deps.goals, projects: deps.projects, learned: { learningCandidates: deps.learningCandidates, evidence: deps.evidence } }, trace: traceEvents, signals: { events: deps.events } }, need.id).catch((e) => ({ formed: [] as never[], resolved: false, error: e instanceof Error ? e.message : String(e) }));
      formedIds = formed.formed.map((r) => r.id);
      reducer = `FORM_INITIAL_REQUIREMENTS -> ${formedIds.length} Requirement(s) created`;
    } else {
      // Existing Need (continuation / update / correction): R interprets the Signal against it; production would enter through the scheduler's RUN_R.
      const detailed = await activateNeedContextDetailed({ needs: deps.needs, goals: deps.goals, projects: deps.projects, learned: { learningCandidates: deps.learningCandidates, evidence: deps.evidence } }, need);
      let eventId: string | undefined;
      const port = createStructuredReasoningPort(provider, {
        needRef: need.id, providerInvocations: deps.providerInvocations as never,
        onTrace: async (t) => { eventId = await persistRTrace({ events: deps.events, workspaceId: o.workspaceId, needId: need!.id, purpose: "SCHEDULER_RUN_R", diagnostics: detailed.diagnostics }, t); },
        getContextInputs: () => ({ ...detailed.context, need: { title: need!.title, currentReality: need!.currentReality, desiredReality: need!.desiredReality, status: need!.status }, originalSignalText: kase.signal, existingRequirements: existing.map((r) => ({ id: r.id, description: r.description, status: r.status })), evidence: [] }),
      });
      await port.run("RUN_R", {}).catch(() => undefined);
      await persistReducerResult({ events: deps.events, workspaceId: o.workspaceId, needId: need.id }, eventId, { reducer: "BENCH_INTERPRETATION_ONLY", note: "existing Need; no canonical mutation" });
      reducer = "existing Need interpreted; no canonical mutation (bench diagnostic)";
    }
  }
  void related;

  // 3. Collect what actually happened, from persisted records.
  const events = (await deps.events.listByWorkspace(o.workspaceId)).filter((e) => need && e.relatedNeedId === need.id);
  const proposals = events.filter((e) => e.type === R_PROPOSAL_EVENT).map((e) => e.payload as Record<string, any>);
  const valid = proposals.filter((p) => p.outcome === "VALID").at(-1);
  const failed = proposals.filter((p) => p.outcome !== "VALID").at(-1);
  const understanding = valid?.proposal as Record<string, any> | undefined;
  const contextRefs = ((valid ?? failed)?.context?.refs ?? []) as { ref: string; title?: string }[];
  const diag = ((valid ?? failed)?.context?.diagnostics?.selected ?? []) as { ref: string; reasons: string[] }[];
  let contextText = contextRefs.map((r) => r.title ?? r.ref).join(" \n ");
  for (const r of contextRefs.filter((c) => c.ref.startsWith("LEARNED:"))) {
    const row = (await deps.learningCandidates.listByWorkspace(o.workspaceId)).find((l) => l.id === r.ref.slice("LEARNED:".length));
    if (row) contextText += ` \n ${row.proposedChange}`;
  }
  const requirementTexts: string[] = ((understanding?.requirementProposals ?? []) as { description: string }[]).map((r) => r.description);
  const outputText = [understanding?.summary, ...requirementTexts, understanding?.needInterpretation?.desiredRealityInterpretation].filter(Boolean).join(" \n ");
  const capsules = need ? await deps.taskCapsules.listByNeed(need.id) : [];
  const work = need ? (await Promise.all((await deps.requirements.listByNeed(need.id)).map((r) => deps.work.listWorkNodesByRequirement(r.id)))).flat() : [];
  const grants = need ? await deps.executionGrants.listByNeed(need.id) : [];
  const mechanicalChecks = runMechanicalChecks(kase, { schemaValid: !!valid, contextText, workCreated: capsules.length + work.length > 0, grantsCreated: grants.length > 0, outputText });

  // 4. Record the run with VERIFIED provenance. A provider that did not actually answer never claims LIVE.
  const validInvocationIds = proposals.filter((p) => p.outcome === "VALID" && p.provider?.invocationId && p.provider?.name === provider.name).map((p) => p.provider.invocationId as string);
  const live = o.claimLive && isLiveProviderName(provider.name) && validInvocationIds.length > 0;
  // REAL-5A: a local self-hosted model is its OWN axis — never LIVE_PROVIDER — and needs invocation evidence just the same.
  const local = provider.name === "LOCAL_SELF_HOSTED" && validInvocationIds.length > 0;
  const provenance: RunProvenance = { ...DEFAULT_PROVENANCE, semantics: live ? "LIVE_PROVIDER" : local ? "LOCAL_SELF_HOSTED" : "FIXTURE" };
  const recorded = await recordRealityRun(deps, {
    runId, personId: o.userId, workspaceId: o.workspaceId, projectId: need?.projectId ?? undefined, needId: need?.id ?? randomUUID(), startedAt: started, finishedAt: new Date().toISOString(),
    provenance, providerMode: live ? "LIVE_PROVIDER" : local ? "LOCAL_SELF_HOSTED" : "OFFLINE_CONTRACT", environmentClass: o.environmentClass ?? "TEST_DB", providerInvocationIds: live || local ? validInvocationIds : undefined,
    notes: `LiveNeedBenchV1 ${kase.id} (${kase.category}); controlled case, agent-authored`,
  });
  const item: BundleItem = {
    runId, caseId: kase.id, category: kase.category, signal: kase.signal, reviewerFocus: kase.expect.reviewerFocus,
    provider: (valid ?? failed)?.provider?.name ?? provider.name, model: (valid ?? failed)?.provider?.model ?? undefined, invocationId: (valid ?? failed)?.provider?.invocationId ?? undefined,
    signalResolution: `${signalStep} (${handled.state})`,
    contextRefs: contextRefs.map((c) => ({ ref: c.ref, title: c.title, why: diag.find((d) => d.ref === c.ref)?.reasons })),
    interpretedNeed: understanding?.needInterpretation ? { current: understanding.needInterpretation.currentRealityInterpretation, desired: understanding.needInterpretation.desiredRealityInterpretation } : undefined,
    summary: understanding?.summary, requirements: requirementTexts,
    questions: ((understanding?.informationQuestions ?? []) as { question: string }[]).map((q) => q.question), unknowns: ((understanding?.unknowns ?? []) as { question: string }[]).map((u) => u.question),
    authorityDemands: ((understanding?.demandProposals ?? []) as { demandType: string; description: string }[]).filter((d) => d.demandType === "AUTHORITY" || d.demandType === "JUDGMENT").map((d) => `${d.demandType}: ${d.description}`),
    reducerResult: reducer, mechanicalChecks, failure: valid ? undefined : failed ? `${failed.outcome}${failed.failureKind ? ` (${failed.failureKind})` : ""}${failed.validationError ? `: ${String(failed.validationError).slice(0, 200)}` : ""}` : handled.state === "FAILED_RECOVERABLY" ? "signal resolution provider failure (recoverable)" : signalStep.includes("NO_ACTION") ? "no Need created (signal resolved to no action)" : undefined,
  };
  void R_REDUCER_RESULT_EVENT;
  // Evaluation evidence only: the reconciliation steps the production Signal path already produced (why R ran, which existing Need/relation was applied). Pure addition to the return value; no behaviour change.
  return { item, runId, needId: need?.id, recorded, resolution: { state: handled.state, handledNeedId: handled.needId ?? null, reason: handled.reason ?? null, steps: handled.steps.map((st) => ({ step: st.step, outcome: st.outcome })) } };
}

/** Each case runs in its OWN workspace (`workspaceFor`), so earlier cases' Needs can never contaminate scope resolution or context of a later case. */
export async function runLiveNeedBench(deps: LiveNeedBenchDeps, provider: ReasoningProvider, o: Omit<LiveNeedBenchRunOptions, "workspaceId" | "userId">, workspaceFor: (kase: LiveNeedBenchCase) => Promise<{ workspaceId: string; userId: string }>, cases: readonly LiveNeedBenchCase[] = LIVE_NEEDBENCH_V1) {
  const items: BundleItem[] = [];
  for (const k of cases) { const w = await workspaceFor(k); items.push((await runLiveNeedBenchCase(deps, provider, k, { ...o, ...w })).item); }
  return items;
}

// ------------------------------------------------------------------ human review ingestion

import { reviewsFromSheet, type ReviewSheet } from "@orbintu/orbi-core";
import { recordRealityReview } from "./reality.js";

/**
 * Persists a HUMAN review sheet through the REALITY_REVIEW mechanism. The
 * sheet must carry the exact human-reviewer attestation and a named person;
 * an agent-looking reviewer is refused. ORBI's original proposal is copied
 * next to every correction (`original`) and the R_PROPOSAL event itself is
 * never touched — a correction is another append-only record.
 */
export async function ingestReviewSheet(deps: RealityDeps, workspaceId: string, sheet: ReviewSheet): Promise<{ ok: true; recorded: number } | { ok: false; reasons: string[] }> {
  const parsed = reviewsFromSheet(sheet);
  if (!parsed.ok) return parsed;
  const events = await deps.events.listByWorkspace(workspaceId);
  let recorded = 0;
  for (const review of parsed.reviews) {
    const run = events.find((e) => e.type === "REALITY_RUN" && (e.payload as { record?: { runId?: string } } | null)?.record?.runId === review.runId);
    if (!run) return { ok: false, reasons: [`unknown run ${review.runId}`] };
    const proposal = events.filter((e) => e.relatedNeedId === run.relatedNeedId && e.type === R_PROPOSAL_EVENT && (e.payload as { outcome?: string }).outcome === "VALID").at(-1)?.payload as { proposal?: Record<string, any> } | undefined;
    const u = proposal?.proposal;
    const originals: Record<string, string | undefined> = {
      NEED_INTERPRETATION_CORRECT: u?.needInterpretation ? `${u.needInterpretation.currentRealityInterpretation} -> ${u.needInterpretation.desiredRealityInterpretation}` : u?.summary,
      COMPLETION_CRITICAL_REQUIREMENTS_CORRECT: ((u?.requirementProposals ?? []) as { description: string }[]).map((r) => r.description).join(" | ") || undefined,
      USER_QUESTIONS_NECESSARY: [...((u?.informationQuestions ?? []) as { question: string }[]).map((q) => q.question), ...((u?.unknowns ?? []) as { question: string }[]).map((x) => x.question)].join(" | ") || undefined,
    };
    const withOriginals = { ...review, answers: Object.fromEntries(Object.entries(review.answers).map(([q, a]) => [q, { ...a, original: a.original ?? originals[q] }])) } as typeof review;
    await recordRealityReview(deps, workspaceId, withOriginals);
    recorded += 1;
  }
  return { ok: true, recorded };
}
