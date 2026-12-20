import type { NTUPlanningProvider } from "@orbintu/ntu-core";
import type {
  ApprovalRequestRepository,
  CapabilityRepository,
  DecisionQueueRepository,
  DecisionResponseRepository,
  ExecutionGrantRepository,
  EvidenceRepository,
  GoalRepository,
  LearningCandidateRepository,
  NTURunRepository,
  NeedRepository,
  NeedRow,
  RequirementRow,
  OpenLoopRepository,
  PolicyRuleRepository,
  ProjectOperatingModelRepository,
  ProjectRepository,
  ProviderInvocationRepository,
  RequirementRepository,
  ResourceRepository,
  ResponsibilityRepository,
  SkillRepository,
  TaskCapsuleRepository,
  WaitConditionRepository,
  WorkRepository,
} from "@orbintu/db";
import {
  buildPersonalWorkPortfolio,
  createBridgePort,
  createInformationPort,
  createNoInformationProvider,
  createRegistryTopologyProvider,
  createStructuredReasoningPort,
  RProviderFailure,
  assessRequirementHandoff,
  driveNeedToCompletion,
  governPortfolioAttention,
  prioritizeRequirements,
  runSchedulerLoop,
  type NeedSufficiencyResult,
  type DemandProposal,
  type OControlPorts,
  type RBIPort,
  type RequirementCoverage,
  type PortfolioGovernanceOptions,
  type SchedulerDeps,
  type SchedulerRunResult,
} from "@orbintu/orbi-core";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { createLedgeredInformationProvider } from "./observation-ledger.js";
import { findSourceResource, scopeTruthSources, type ScopedTruthSources } from "./real-resources.js";
import { createPlannedInformationProvider, createTruthEvidenceView, deriveInformationDemand, type AvailableSources, type InformationDemand, type TruthRegistryEntry } from "./truth.js";
import { computeNeedReadiness, recordReadiness, type NeedFrontier } from "./readiness.js";
import { HUMAN_REVIEW_RESPONDED } from "./human-decisions.js";
import { learnFromNeedOutcome } from "./learning-compounding.js";
import { checkCompletedNeeds, closeNeedIfReady, latestCompletionRecord, type NeedClosureResult, type NeedOutcomeDeps } from "./need-outcome.js";
import { runExecutionPass, type CommandRunner, type ExecutionPassResult, type NtuExecutionDeps, type SandboxExecution } from "./ntu-execution.js";
import { formJustifiedWork, revalidateWork, type JustifiedWorkDeps, type JustifiedWorkResult } from "./justified-work.js";
import { computeCanonicalSignals, recordAskUser, toTraceEntry, withBLedger, withILedger, withRLedger, readLedger, type OrchestrationContext, type OrchestrationDeps, type OrchestrationTraceEntry } from "./orchestration.js";
import { createCoveragePort, resolveUnresolvedDemand, type DemandSource } from "./coverage.js";
import { activateNeedContextDetailed, safetyScopeForNeed } from "./context-activation.js";
import { persistReducerResult, persistRTrace } from "./r-trace.js";
import { loadNeedSignals, NEED_SIGNAL_EVENT, signalInputsForR } from "./need-signals.js";
import { workMayProceed } from "./product/review-state.js";
import { applyParticipationIntents } from "./semantic-guards.js";
import { formInitialRequirements, reformRequirementsFromFollowUps } from "./requirement-formation.js";
import { formWork, type WorkFormationResult } from "./work-formation.js";
import { recordLearningFromOutcome, type LearningReturnResult } from "./learning-return.js";
import { scheduleReasoningProvider, type InferenceSchedulerOption } from "./inference-scheduler.js";

export interface PortfolioCycleDeps {
  needs: Pick<NeedRepository, "listByWorkspace" | "getById" | "updateWithVersion">;
  goals: Pick<GoalRepository, "listByWorkspace">;
  projects: Pick<ProjectRepository, "listByWorkspace">;
  decisionQueue: Pick<DecisionQueueRepository, "listPending" | "create" | "listByNeed" | "getById" | "updateStatus">;
  requirements: Pick<RequirementRepository, "getById" | "listByNeed" | "updateWithVersion" | "create">;
  evidence: Pick<EvidenceRepository, "listBySubject" | "getById" | "create"> & Partial<Pick<EvidenceRepository, "createIdempotent">>;
  work: Pick<WorkRepository, "listWorkNodesByRequirement" | "createDemandAtom" | "createWorkNode"> & Partial<Pick<WorkRepository, "listDemandAtomsByRequirement" | "createWorkNodeIdempotent" | "setWorkNodeValidity" | "getWorkNodeById">>;
  taskCapsules: Pick<TaskCapsuleRepository, "create" | "getById"> & Partial<Pick<TaskCapsuleRepository, "listByRequirement" | "setValidity" | "listByNeed">>;
  ntuRuns: Pick<NTURunRepository, "create" | "appendEvent" | "complete"> & Partial<Pick<NTURunRepository, "createAttempt" | "finish" | "listEvents" | "listByTaskCapsule">>;
  openLoops: Pick<OpenLoopRepository, "create">;
  skills: Pick<SkillRepository, "listByWorkspace">;
  resources: Pick<ResourceRepository, "listByWorkspace">;
  capabilities?: Pick<CapabilityRepository, "listByKind"> & Partial<Pick<CapabilityRepository, "listByWorkspace">>;
  responsibilities?: Pick<ResponsibilityRepository, "listByWorkspace">;
  waitConditions?: Pick<WaitConditionRepository, "listByNeed">;
  projectOperatingModels?: Pick<ProjectOperatingModelRepository, "getByProject">;
  /** INTEL-4, optional: when supplied together with `capabilities` and `work.listDemandAtomsByRequirement`, B is the real Coverage Intelligence port (permission-, availability- and scope-aware) instead of the legacy lexical registry query, and O treats RUN_B as a gap only when unresolved Demand exists. */
  policyRules?: Pick<PolicyRuleRepository, "listByWorkspace">;
  /** INTEL-5, optional (requires the INTEL-4 coverage deps): O selects RUN_R/RUN_B/RUN_I from canonical persisted state and an operation ledger instead of the per-call fixed sequence, so it continues correctly across ticks and restarts. */
  orchestration?: OrchestrationDeps & { fieldRefFor?: (need: NeedRow) => string | undefined; /** INTEL-8: run bounded NTU execution + independent verification for justified capsules each tick. Default false — only registered commands can ever run. */ executeWork?: boolean; commandRunner?: CommandRunner; /** REAL-3: execute machine Work only inside a disposable environment (see `SandboxExecution`). */ sandbox?: SandboxExecution };
  /** Provider-independent per Section 6 — the caller supplies whatever `createReasoningProviderFromEnv()` resolved to (real once configured, the honest no-provider default otherwise). Used for real first-Requirement formation, R's own recursive port inside `runSchedulerLoop`, and real Work formation. */
  reasoningProvider: ReasoningProvider;
  /** RR-13 (Real Runtime Telemetry), optional: every real R call this cycle makes (Requirement formation, the scheduler's own recursive R, Work formation — ORBI cognition only; NTU planning is NTU's own capability and is not recorded here) records real provider/model metadata, cost, and latency via `@orbintu/db`'s `ProviderInvocationRepository`. Omit to keep every pre-RR-13 call site's exact prior (unrecorded) behavior. */
  providerInvocations?: Pick<ProviderInvocationRepository, "create">;
  /** RR-08, optional: the real, authorized filesystem root NTU-owned WorkNodes may be dispatched against this cycle. Omitting it keeps RR-07's own prior behavior — a real TaskCapsule is still created, it is just never automatically dispatched. */
  authorizedRoot?: string;
  /** Optional: NTU's OWN planning provider (a user-owned execution capability), forwarded to NTU dispatch. Never derived from `reasoningProvider`: ORBI's model supply and its credentials do not reach NTU. Omitted = capsules needing a planner resolve to `NO_PLAN`. */
  ntuPlanning?: NTUPlanningProvider;
  /** RR-10B, optional: when supplied, a real COMPLETED/VERIFIED outcome is routed into the real learning pipeline (`recordLearningFromOutcome`). Omitting it keeps every pre-RR-10B call site's exact prior behavior — a real completion still happens, it is just never recorded as a learning data point. */
  /** INTEL-3, optional: typed Information Demands (by Requirement id) plus the sources actually available. When a demand exists for the target Requirement, O's RUN_I gathers through the planned-source provider (real observation -> Evidence); otherwise I keeps the honest no-provider default. */
  truthSources?: { available: AvailableSources; /** REAL-2: per-Project registrations; a Project's Need sees only its own (see `scopeTruthSources`). */ projects?: ScopedTruthSources["projects"]; /** Explicit demands (tests/overrides). */ demands?: Readonly<Record<string, InformationDemand>>; /** Registered source bindings: when present, the demand is DERIVED from the target Requirement instead of supplied. */ entries?: readonly TruthRegistryEntry[] };
  learningCandidates?: Pick<LearningCandidateRepository, "create" | "listByTarget" | "updateStatus">;
  /** INTEL-9, optional: the typed human-approval loop for approval-gated Work (ApprovalRequest → DecisionResponse → ExecutionGrant). Omitted keeps approval-gated Work paused with only a Decision queued. */
  approvalRequests?: Pick<ApprovalRequestRepository, "create" | "getById" | "listByNeed">;
  decisionResponses?: Pick<DecisionResponseRepository, "create" | "getById" | "listByApprovalRequest">;
  executionGrants?: Pick<ExecutionGrantRepository, "create" | "getById" | "listByNeed" | "updateWithVersion">;
  /** BACKEND-04c (Phase 3F), optional: every real R call this cycle makes (first-Requirement formation, re-formation after a correction, Need O's own recursive R, and Work formation's own demandProposals call) goes through the real, DB-backed InferenceScheduler admission gate before reaching the provider. `job-loop.ts`'s durable `NEED_REQUIREMENTS_FORM` path already covers the most common real trigger; this closes the same gap for the tick-driven `portfolio-cycle-loop.ts` path. Omit to keep the exact prior (unscheduled) behavior — every existing caller is unaffected. */
  scheduler?: InferenceSchedulerOption;
}

export type NeedCycleOutcome =
  | {
      needId: string;
      kind: "SCHEDULED";
      result: SchedulerRunResult;
      requirementsFormed?: number;
      workFormations: readonly WorkFormationResult[];
      learningReturn?: LearningReturnResult;
      /** INTEL-4: B's most recent coverage result for the target Requirement, when Coverage Intelligence is enabled. */
      coverage?: RequirementCoverage;
      /** INTEL-5: machine-readable per-step orchestration trace (operational state only). */
      orchestrationTrace?: readonly OrchestrationTraceEntry[];
      /** INTEL-6: every unresolved Requirement worked this tick, in priority order. */
      perRequirement?: readonly { requirementId: string; result: SchedulerRunResult; coverage?: RequirementCoverage; orchestrationTrace?: readonly OrchestrationTraceEntry[] }[];
      /** INTEL-8: bounded execution + independent verification performed this tick. */
      execution?: readonly ExecutionPassResult[];
      /** INTEL-7: Work formed (or refused, with reasons) at the FORM_WORK boundary by the justified-formation gate. */
      justifiedWork?: JustifiedWorkResult;
      /** INTEL-6: Need-level Minimum Sufficient Intelligence — derived from canonical state, never set by a caller. */
      msi?: NeedSufficiencyResult;
      /** INTEL-6: Human Working Frontier (allocation contract, not Work). */
      frontier?: NeedFrontier;
      /** INTEL-9: ORBI's Need-level outcome assessment / closure for this tick. */
      closure?: NeedClosureResult;
    }
  | { needId: string; kind: "NEEDS_REQUIREMENT_FORMATION" }
  /** REAL-1: the (live) provider failed for this Need. Nothing was invented or mutated; the Need is retried on a later tick and other Needs are unaffected. */
  | { needId: string; kind: "R_PROVIDER_FAILURE"; failureKind: string }
  | { needId: string; kind: "ALL_REQUIREMENTS_SATISFIED"; msi?: NeedSufficiencyResult; frontier?: NeedFrontier; closure?: NeedClosureResult };

export interface PortfolioCycleResult {
  needsProcessed: readonly NeedCycleOutcome[];
  needsDeferredCount: number;
  needsAsleepCount: number;
  deadlineConflictCount: number;
  governanceRationale: string;
}

/**
 * RR-04/RR-05/RR-06 — the real Portfolio O <-> Need O interaction
 * (Section 5), the real recursive R/B/I invocation Need O has always
 * been capable of but which no production code path had ever driven
 * (Section 11), and the real bootstrap from a bare Need to its first
 * Requirement. Portfolio O (`governPortfolioAttention`, POR-08)
 * decides *which* real Needs deserve processing this cycle; for each
 * one, Need O (`runSchedulerLoop`, PR20) actually runs, recursively
 * invoking R/B/I through real ports exactly as it has always been able
 * to — this function is the first real caller to ever construct those
 * ports and hand them to it in production.
 *
 * **A real, honest limit found while building RR-04/05** (not
 * previously documented in RR-01): `runSchedulerLoop` requires an
 * existing `requirementId` — nothing in this codebase had a real,
 * automated path from "a bare Need with zero Requirements" to "R forms
 * its first real Requirement." Closed in RR-06 by
 * `formInitialRequirements` (`requirement-formation.ts`), which reuses
 * INT-03's own `createStructuredReasoningPort` and its already-real
 * `Understanding.requirementProposals` field — a genuine result-
 * parsing contract that already existed, just had zero real callers
 * for this exact purpose (`RequirementProposalSchema`'s own doc
 * comment: "never itself a Requirement row; creating one is still Need
 * Runtime's job"). With no live provider configured, this honestly
 * forms zero Requirements (the same "no provider means an honest empty
 * result" discipline `createSignalResolver` already established) and
 * the Need correctly stays reported as `NEEDS_REQUIREMENT_FORMATION` —
 * never a fabricated Requirement.
 *
 * Real ports constructed here:
 * - **R**: `createStructuredReasoningPort` — the real, INT-03 context-
 *   aware structured port (real Need/Requirement/Evidence content,
 *   real JSON-schema-validated output), not the bare, context-blind
 *   `createReasoningPort`/`createDefaultReasoningPort`. Provider-
 *   independent per Section 6: real once `MODEL_PROVIDER`/
 *   `MODEL_API_KEY` are configured, the honest no-provider fallback
 *   otherwise.
 * - **B**: `createBridgePort` over `createRegistryTopologyProvider` —
 *   real, deterministic Skill/Resource/Capability catalog matching,
 *   no model call needed; B has never required live intelligence to
 *   be real.
 * - **I**: `createInformationPort` over `createNoInformationProvider()`
 *   — honestly unconfigured. Real bounded retrieval needs NTU file
 *   access (Section 15), which this milestone does not yet wire; `I`
 *   still reports real, already-known Evidence for the subject, just
 *   never gathers new Evidence yet.
 */
export interface RunPortfolioCycleOptions extends PortfolioGovernanceOptions {
  /** Real clock injection for deterministic tests (e.g. a compressed multi-day structural continuity run) — defaults to `Date.now()`. Threaded through to `buildPersonalWorkPortfolio`'s own `now`. */
  now?: Date;
}

export async function runPortfolioCycle(deps: PortfolioCycleDeps, workspaceId: string, options?: RunPortfolioCycleOptions): Promise<PortfolioCycleResult> {
  const portfolio = await buildPersonalWorkPortfolio(
    {
      needs: deps.needs,
      goals: deps.goals,
      projects: deps.projects,
      decisionQueue: deps.decisionQueue,
      responsibilities: deps.responsibilities,
      waitConditions: deps.waitConditions,
      projectOperatingModels: deps.projectOperatingModels,
    },
    workspaceId,
    { now: options?.now },
  );

  const governance = governPortfolioAttention(portfolio, options);

  // INTEL-9: a completed Need is not immutable fiction — a new completion-critical Requirement, or a regression of an outcome that must keep holding, reopens it (time alone never does).
  // REAL-2: this pass is workspace-wide, so it cannot know which Project's sources a completed Need may use. When sources are registered per Project it therefore uses NONE (fail closed) rather than risk observing one Project's repository on behalf of another; per-Need closure below uses the Need's own scoped sources.
  const outcomeDeps = needOutcomeDeps(deps.truthSources?.projects ? { ...deps, truthSources: undefined } : deps);
  const reopened = outcomeDeps ? (await checkCompletedNeeds(outcomeDeps, workspaceId)).filter((r) => r.result.reopened).map((r) => r.needId) : [];

  const schedulerDeps: SchedulerDeps = {
    // INTEL-9: with orchestration on, "every Requirement resolved" never closes a Need by itself — ORBI's Need-level outcome gate does.
    needCompletionGoverned: !!outcomeDeps,
    needs: deps.needs,
    requirements: deps.requirements,
    evidence: deps.evidence,
    work: deps.work,
    waitConditions: deps.waitConditions,
    decisionQueue: deps.decisionQueue,
  };

  const needsProcessed: NeedCycleOutcome[] = [];
  // A Need reopened this tick is processed this tick (it is UNDERSTANDING again).
  const toProcess = [...governance.needsToProcess];
  for (const id of reopened) { const n = await deps.needs.getById(id); if (n && !toProcess.some((x) => x.id === id)) toProcess.push(n); }
  for (const need of toProcess) {
    try {
      needsProcessed.push(await processOneNeed(deps, schedulerDeps, workspaceId, need));
    } catch (error) {
      if (!(error instanceof RProviderFailure)) throw error;
      needsProcessed.push({ needId: need.id, kind: "R_PROVIDER_FAILURE", failureKind: error.kind });
    }
  }

  return {
    needsProcessed,
    needsDeferredCount: governance.needsDeferred.length,
    needsAsleepCount: governance.needsAsleep.length,
    deadlineConflictCount: governance.deadlineConflicts.length,
    governanceRationale: governance.rationale,
  };
}

async function processOneNeed(
  deps: PortfolioCycleDeps,
  schedulerDeps: SchedulerDeps,
  workspaceId: string,
  need: NeedRow,
): Promise<NeedCycleOutcome> {
  // REAL-2: project scope beats similarity — a Need in a Project sees only that Project's registered sources.
  const scoped = scopeTruthSources(deps.truthSources, need.projectId);
  // REAL-3: with a sandbox provider configured, the environment observation surface exists in principle (B/MSI can plan verification against it); it has NO root until an environment is actually created.
  deps = { ...deps, truthSources: scoped && deps.orchestration?.sandbox ? { ...scoped, available: { ...scoped.available, sandboxFile: {} } } : scoped };
  let requirements = await deps.requirements.listByNeed(need.id);
  let requirementsFormed = 0;

  if (requirements.length === 0) {
    const formation = await formInitialRequirements(
      { needs: deps.needs, requirements: deps.requirements, reasoningProvider: deps.reasoningProvider, providerInvocations: deps.providerInvocations, scheduler: deps.scheduler, contextSources: { needs: deps.needs, goals: deps.goals, projects: deps.projects, learned: learnedDeps(deps), events: deps.orchestration?.events }, trace: deps.orchestration?.events ? { events: deps.orchestration.events } : undefined, signals: deps.orchestration?.events ? { events: deps.orchestration.events } : undefined, learning: deps.learningCandidates, decisionSink: deps.decisionQueue },
      need.id,
    );
    if (formation.formed.length === 0) {
      return { needId: need.id, kind: "NEEDS_REQUIREMENT_FORMATION" };
    }
    requirements = [...formation.formed];
    requirementsFormed = formation.formed.length;
  }

  // REAL-5A: a later instruction/correction from the person may change what must become true; R re-forms Requirements (additive, history kept) before this tick works them.
  if (requirements.length > 0 && deps.orchestration?.events) {
    const reformed = await reformRequirementsFromFollowUps(
      { needs: deps.needs, requirements: deps.requirements, events: deps.orchestration.events, decisionSink: deps.decisionQueue, reasoningProvider: deps.reasoningProvider, providerInvocations: deps.providerInvocations, scheduler: deps.scheduler, contextSources: { needs: deps.needs, goals: deps.goals, projects: deps.projects, learned: learnedDeps(deps), events: deps.orchestration?.events } },
      need.id,
    );
    if (reformed.added.length > 0) { requirements = await deps.requirements.listByNeed(need.id); requirementsFormed += reformed.added.length; }
  }

  // INTEL-6: with orchestration on, every unresolved Requirement is worked in deterministic priority order (criticality, dependency readiness, status) and Need-level MSI + the Human Working Frontier are derived from canonical state; without it, the exact prior "first non-VERIFIED Requirement" behavior is unchanged.
  const orchestrated = !!(deps.policyRules && deps.capabilities?.listByWorkspace && deps.work.listDemandAtomsByRequirement && deps.orchestration?.events);
  const unresolved = (r: { status: string }) => r.status !== "VERIFIED" && r.status !== "NOT_APPLICABLE";
  const targets = orchestrated ? prioritizeRequirements(requirements).filter(unresolved) : requirements.filter((requirement) => requirement.status !== "VERIFIED").slice(0, 1);
  if (targets.length === 0) {
    // Every real Requirement is already resolved — `runSchedulerLoop` would throw IllegalControlTransitionError on an already-satisfied Requirement, so never call it needlessly.
    const readiness = orchestrated ? await readinessFor(deps, need, requirements) : undefined;
    const closure = await closeNeed(deps, need, requirements);
    return { needId: need.id, kind: "ALL_REQUIREMENTS_SATISFIED", ...(readiness ? { msi: readiness.msi, frontier: readiness.frontier } : {}), ...(closure ? { closure } : {}) };
  }

  const jdeps = orchestrated ? justifiedDeps(deps) : undefined;
  if (jdeps) await revalidateWork(jdeps, need.id);
  const outcomes: NeedCycleOutcome[] = [];
  for (const target of targets) outcomes.push(await processTarget(deps, schedulerDeps, workspaceId, need, target, requirementsFormed));
  const primary = outcomes[0]!;
  const xdeps = jdeps ? executionDeps(deps, jdeps, need.workspaceId) : undefined;
  const execution = xdeps ? await runExecutionPass(xdeps, need.id) : undefined;
  if (!orchestrated || primary.kind !== "SCHEDULED") return primary;
  const fresh = await deps.requirements.listByNeed(need.id);
  const readiness = await readinessFor(deps, need, fresh);
  const closure = await closeNeed(deps, need, fresh);
  return {
    ...primary,
    closure,
    perRequirement: outcomes.flatMap((o, i) => (o.kind === "SCHEDULED" ? [{ requirementId: targets[i]!.id, result: o.result, coverage: o.coverage, orchestrationTrace: o.orchestrationTrace }] : [])),
    msi: readiness.msi,
    frontier: readiness.frontier,
    execution,
  };
}

function learnedDeps(deps: PortfolioCycleDeps) {
  return deps.learningCandidates ? { learningCandidates: deps.learningCandidates, evidence: deps.evidence } : undefined;
}

function needOutcomeDeps(deps: PortfolioCycleDeps): NeedOutcomeDeps | undefined {
  if (!deps.policyRules || !deps.capabilities?.listByWorkspace || !deps.work.listDemandAtomsByRequirement || !deps.orchestration?.events) return undefined;
  return {
    needs: deps.needs, requirements: deps.requirements, evidence: deps.evidence, decisionQueue: deps.decisionQueue, events: deps.orchestration.events,
    approvalRequests: deps.approvalRequests, decisionResponses: deps.decisionResponses, waitConditions: deps.waitConditions as NeedOutcomeDeps["waitConditions"],
    openLoops: deps.openLoops as unknown as NeedOutcomeDeps["openLoops"], taskCapsules: deps.taskCapsules.listByNeed ? { listByNeed: deps.taskCapsules.listByNeed } : undefined,
    truth: deps.truthSources?.entries ? { available: deps.truthSources.available, entries: deps.truthSources.entries } : undefined,
  };
}

/** ORBI's Need-level closure: lifecycle sync, then (only if the outcome contract holds on current state) VERIFY_NEED and COMPLETE_NEED. Learning return stays the pre-existing mechanical hook, fired only on a real completion. */
async function closeNeed(deps: PortfolioCycleDeps, need: NeedRow, requirements: readonly RequirementRow[]): Promise<NeedClosureResult | undefined> {
  const od = needOutcomeDeps(deps);
  if (!od) return undefined;
  const closure = await closeNeedIfReady(od, need.id);
  if (closure?.performed.includes("COMPLETE_NEED") && deps.learningCandidates) {
    // INTEL-10: learning from a VERIFIED Need outcome (one distinct completed Need = one data point; policy decides promotion; project-scoped only).
    const completion = await latestCompletionRecord(od, need.workspaceId, need.id);
    const fresh = (await deps.needs.getById(need.id)) ?? need;
    if (completion) await learnFromNeedOutcome({ learningCandidates: deps.learningCandidates, needs: deps.needs, taskCapsules: deps.taskCapsules.listByNeed ? { listByNeed: deps.taskCapsules.listByNeed } : undefined }, fresh, completion.record);
    void requirements;
  }
  return closure;
}

async function readinessFor(deps: PortfolioCycleDeps, need: NeedRow, requirements: readonly RequirementRow[]) {
  const ctx = orchestrationContext(deps)!;
  const readinessDeps = { learningCandidates: deps.learningCandidates, waitConditions: deps.waitConditions, fieldRefFor: deps.orchestration?.fieldRefFor };
  const readiness = await computeNeedReadiness(ctx, readinessDeps, need, requirements);
  await recordReadiness(ctx, need, readiness);
  return readiness;
}

function justifiedDeps(deps: PortfolioCycleDeps): JustifiedWorkDeps | undefined {
  const orch = orchestrationContext(deps);
  if (!orch || !deps.taskCapsules.listByRequirement || !deps.taskCapsules.setValidity || !deps.work.createWorkNodeIdempotent || !deps.work.setWorkNodeValidity || !deps.work.listDemandAtomsByRequirement) return undefined;
  return {
    orch,
    readinessDeps: { learningCandidates: deps.learningCandidates, waitConditions: deps.waitConditions, fieldRefFor: deps.orchestration?.fieldRefFor },
    needs: deps.needs, requirements: deps.requirements, evidence: deps.evidence,
    work: { createDemandAtom: deps.work.createDemandAtom, listDemandAtomsByRequirement: deps.work.listDemandAtomsByRequirement, createWorkNodeIdempotent: deps.work.createWorkNodeIdempotent, listWorkNodesByRequirement: deps.work.listWorkNodesByRequirement, setWorkNodeValidity: deps.work.setWorkNodeValidity },
    taskCapsules: { create: deps.taskCapsules.create, listByRequirement: deps.taskCapsules.listByRequirement, setValidity: deps.taskCapsules.setValidity },
    decisionQueue: deps.decisionQueue,
    approvals: deps.approvalRequests && deps.executionGrants ? { approvalRequests: deps.approvalRequests, executionGrants: deps.executionGrants, decisionQueue: deps.decisionQueue } : undefined,
  };
}

function orchestrationContext(deps: PortfolioCycleDeps): OrchestrationContext | undefined {
  if (!(deps.policyRules && deps.capabilities?.listByWorkspace && deps.work.listDemandAtomsByRequirement && deps.orchestration?.events)) return undefined;
  return {
    ...deps.orchestration,
    coverage: { skills: deps.skills, resources: deps.resources, capabilities: { listByWorkspace: deps.capabilities.listByWorkspace }, policyRules: deps.policyRules, work: { listDemandAtomsByRequirement: deps.work.listDemandAtomsByRequirement } },
    evidence: deps.evidence,
    truth: deps.truthSources?.entries ? { available: deps.truthSources.available, entries: deps.truthSources.entries } : undefined,
    taskSignals: async (requirementId) => {
      if (!deps.taskCapsules.listByRequirement || !deps.ntuRuns.listByTaskCapsule) return [];
      const ids: string[] = [];
      for (const c of await deps.taskCapsules.listByRequirement(requirementId)) for (const r of await deps.ntuRuns.listByTaskCapsule(c.id)) if (r.errorClass === "TASK_SCOPE_WRONG") ids.push(r.id);
      // INTEL-9: a rejected human review is also a signal that changes the Requirement's semantic state, so ORBI re-reasons instead of repeating the same Work.
      const owner = await deps.requirements.getById(requirementId);
      const ownerNeed = owner ? await deps.needs.getById(owner.needId) : undefined;
      // REAL-1B: a later instruction / correction from the person changes the Requirement's semantic state, so O's RUN_R is no longer current and R re-reasons (and compiled Work goes stale).
      if (ownerNeed) for (const e of await deps.orchestration!.events.listByWorkspace(ownerNeed.workspaceId)) if (e.type === NEED_SIGNAL_EVENT && e.relatedNeedId === ownerNeed.id && (e.payload as { role?: string } | null)?.role !== "ORIGINAL") ids.push(e.id);
      if (ownerNeed) for (const e of await deps.orchestration!.events.listByWorkspace(ownerNeed.workspaceId)) if (e.type === HUMAN_REVIEW_RESPONDED && e.relatedRequirementId === requirementId && (e.payload as { verdict?: string } | null)?.verdict === "REJECT") ids.push(e.id);
      return ids;
    },
  };
}

function executionDeps(deps: PortfolioCycleDeps, j: JustifiedWorkDeps, workspaceId: string): NtuExecutionDeps | undefined {
  if (!deps.orchestration?.executeWork || !deps.ntuRuns.createAttempt || !deps.ntuRuns.finish || !deps.ntuRuns.listEvents || !deps.ntuRuns.listByTaskCapsule || !deps.taskCapsules.listByNeed || !deps.work.getWorkNodeById) return undefined;
  return {
    justified: j, workspaceId, needs: deps.needs, requirements: deps.requirements, evidence: deps.evidence,
    taskCapsules: { getById: deps.taskCapsules.getById, listByNeed: deps.taskCapsules.listByNeed, listByRequirement: deps.taskCapsules.listByRequirement!, setValidity: deps.taskCapsules.setValidity! },
    work: { getWorkNodeById: deps.work.getWorkNodeById, setWorkNodeValidity: deps.work.setWorkNodeValidity!, listWorkNodesByRequirement: deps.work.listWorkNodesByRequirement },
    ntuRuns: { createAttempt: deps.ntuRuns.createAttempt, finish: deps.ntuRuns.finish, appendEvent: deps.ntuRuns.appendEvent, listEvents: deps.ntuRuns.listEvents, listByTaskCapsule: deps.ntuRuns.listByTaskCapsule },
    runCommand: deps.orchestration.commandRunner,
    ...(deps.orchestration.sandbox ? { sandbox: deps.orchestration.sandbox } : {}),
  };
}

async function processTarget(
  deps: PortfolioCycleDeps,
  schedulerDeps: SchedulerDeps,
  workspaceId: string,
  need: NeedRow,
  target: RequirementRow,
  requirementsFormed: number,
): Promise<NeedCycleOutcome> {
  // INTEL-3C: the demand is derived from the real Requirement (and its
  // real evidence) via the registered bindings; explicit demands only
  // override. No demand -> I keeps the honest no-provider default.
  const resourceRows = deps.truthSources ? await deps.resources.listByWorkspace(workspaceId) : [];
  let demand: InformationDemand | undefined = deps.truthSources?.demands?.[target.id];
  if (!demand && deps.truthSources?.entries) {
    const known = await deps.evidence.listBySubject("REQUIREMENT", target.id);
    demand = deriveInformationDemand(target, known, { available: deps.truthSources.available, entries: deps.truthSources.entries }) ?? undefined;
  }
  const effectiveSchedulerDeps: SchedulerDeps = demand ? { ...schedulerDeps, evidence: createTruthEvidenceView(schedulerDeps.evidence, target.id, demand) } : schedulerDeps;

  // INTEL-4: R's own already-produced demandProposals are the Demand B covers (persisted DemandAtoms, when Work already formed them, take precedence).
  const coverageEnabled = !!(deps.policyRules && deps.capabilities?.listByWorkspace && deps.work.listDemandAtomsByRequirement);
  const demandSource: DemandSource = {};
  let lastCoverage: RequirementCoverage | undefined;
  const captureDemand = (inner: RBIPort): RBIPort => ({
    async run(state, context) {
      const proposal = await inner.run(state, context);
      const artifact = proposal.payload?.artifact as { kind?: string; demandProposals?: readonly DemandProposal[] } | undefined;
      if (artifact?.kind === "UNDERSTANDING") demandSource.proposals = artifact.demandProposals ?? [];
      return proposal;
    },
  });
  const orchestrationOn = coverageEnabled && !!deps.orchestration?.events;
  const orch: OrchestrationContext | undefined = orchestrationOn ? orchestrationContext(deps) : undefined;
  const freshRows = async () => ({ need: (await deps.needs.getById(need.id)) ?? need, requirement: (await deps.requirements.getById(target.id)) ?? target });
  const workDeps = { work: { listDemandAtomsByRequirement: deps.work.listDemandAtomsByRequirement! } };
  const trace: OrchestrationTraceEntry[] = [];
  if (orch) {
    // Resume from canonical state: R's last compiled Demand comes from the ledger, not process memory.
    const prior = (await readLedger(orch, need.workspaceId, target.id)).filter((o) => o.op === "RUN_R").pop();
    if (prior?.demand) demandSource.proposals = prior.demand.map((d) => ({ kind: "DEMAND_PROPOSAL" as const, demandType: d.type as DemandProposal["demandType"], description: d.description }));
  }
  const demandAware: SchedulerDeps = orch
    ? {
        ...effectiveSchedulerDeps,
        canonicalSignals: async (requirementId) => {
          const { need: n, requirement: r } = await freshRows();
          void requirementId;
          return (await computeCanonicalSignals(orch, workDeps, n, r)).signals;
        },
        onStep: async (step) => {
          trace.push(toTraceEntry(step));
          if (step.action === "ASK_USER" && step.gaps.humanInputGap) {
            const { need: n, requirement: r } = await freshRows();
            await recordAskUser(orch, workDeps, n, r);
          }
        },
      }
    : coverageEnabled
    ? {
        ...effectiveSchedulerDeps,
        unresolvedDemandCount: async (requirementId) => {
          const persisted = (await deps.work.listDemandAtomsByRequirement!(requirementId)).filter((a) => !a.satisfied);
          if (persisted.length === 0 && demandSource.proposals === undefined) return undefined; // R has not run yet: demand not yet known
          return (await resolveUnresolvedDemand({ work: { listDemandAtomsByRequirement: deps.work.listDemandAtomsByRequirement! } }, requirementId, demandSource)).length;
        },
      }
    : effectiveSchedulerDeps;

  // REAL-1: persist what R was given / answered (append-only), and link what the reducers then did with it.
  let lastProposalEventId: string | undefined;
  let lastDiagnostics: import("./context-activation.js").ContextDiagnostics | undefined;
  const traceEvents = deps.orchestration?.events;
  const wrapR = (inner: RBIPort): RBIPort => (orch ? withRLedger(inner, orch, freshRows, demandSource, async (demand, proposal) => {
    if (!traceEvents) return;
    // REAL-1B: a proposed participation intent is applied only if it is verifiably the person's own words (see applyParticipationIntents).
    const intents = ((proposal.payload as { artifact?: { participationIntents?: never[] } } | undefined)?.artifact?.participationIntents ?? []) as never[];
    const participation = intents.length > 0 && deps.learningCandidates ? await applyParticipationIntents({ learningCandidates: deps.learningCandidates, events: traceEvents }, { id: need.id, workspaceId: need.workspaceId }, intents) : undefined;
    await persistReducerResult({ events: traceEvents, workspaceId: need.workspaceId, needId: need.id, requirementId: target.id }, lastProposalEventId, { reducer: "SCHEDULER_RUN_R", compiledDemand: demand, handoff: assessRequirementHandoff({ description: target.description, demands: demand }), ...(participation ? { participation } : {}) });
  }) : captureDemand(inner));
  const wrapB = (inner: RBIPort): RBIPort => (orch ? withBLedger(inner, orch, workDeps, freshRows) : inner);
  const wrapI = (inner: RBIPort): RBIPort => (orch ? withILedger(inner, orch, freshRows) : inner);

  const scheduledReasoningProvider = deps.scheduler
    ? scheduleReasoningProvider(deps.reasoningProvider, deps.scheduler.admissions, {
        operationId: `scheduler-run-r:${target.id}`,
        workspaceId: need.workspaceId,
        userId: deps.scheduler.userId,
        provider: deps.reasoningProvider.name,
        model: deps.reasoningProvider.profile?.model,
        leaseMs: deps.scheduler.leaseMs,
        limits: deps.scheduler.limits,
      })
    : deps.reasoningProvider;
  const ports: OControlPorts = {
    r: wrapR(createStructuredReasoningPort(scheduledReasoningProvider, {
      safety: await safetyScopeForNeed({ projects: deps.projects }, need),
      needRef: need.id,
      providerInvocations: deps.providerInvocations,
      workspaceId: need.workspaceId,
      userId: deps.scheduler?.userId,
      onTrace: traceEvents ? async (t) => { lastProposalEventId = await persistRTrace({ events: traceEvents, workspaceId: need.workspaceId, needId: need.id, requirementId: target.id, purpose: "SCHEDULER_RUN_R", diagnostics: lastDiagnostics }, t); } : undefined,
      getContextInputs: async () => {
        const currentNeed = await deps.needs.getById(need.id);
        const knownEvidence = await deps.evidence.listBySubject("REQUIREMENT", target.id);
        const detailed = await activateNeedContextDetailed({ needs: deps.needs, goals: deps.goals, projects: deps.projects, learned: learnedDeps(deps) }, currentNeed ?? need);
        const activated = detailed.context;
        lastDiagnostics = detailed.diagnostics;
        return {
          ...activated,
          need: {
            title: currentNeed?.title ?? need.title,
            currentReality: currentNeed?.currentReality,
            desiredReality: currentNeed?.desiredReality,
            status: currentNeed?.status ?? need.status,
          },
          ...signalInputsForR(currentNeed?.title ?? need.title, deps.orchestration?.events ? await loadNeedSignals(deps.orchestration.events, need.workspaceId, need.id) : { followUps: [] }),
          existingRequirements: [{ id: target.id, description: target.description, status: target.status }],
          evidence: knownEvidence.map((row) => ({ evidenceId: row.id, type: row.type, proposition: row.proposition, observedAt: row.observedAt.toISOString() })),
        };
      },
    })),
    b: wrapB(coverageEnabled
      ? createCoveragePort({
          skills: deps.skills, resources: deps.resources, capabilities: { listByWorkspace: deps.capabilities!.listByWorkspace! }, policyRules: deps.policyRules!, work: { listDemandAtomsByRequirement: deps.work.listDemandAtomsByRequirement! },
          need, requirement: target, demand: demandSource,
          truth: deps.truthSources?.entries ? { available: deps.truthSources.available, entries: deps.truthSources.entries } : undefined,
          onCoverage: (c) => { lastCoverage = c; },
        })
      : createBridgePort(createRegistryTopologyProvider({ skills: deps.skills, resources: deps.resources, capabilities: deps.capabilities }, workspaceId))),
    i: wrapI(createInformationPort(
      deps.evidence,
      demand && deps.truthSources
        ? (deps.orchestration?.events
            ? createLedgeredInformationProvider({
                evidence: deps.evidence, workspaceId, demand, available: deps.truthSources.available,
                ledger: { events: deps.orchestration.events, projectId: need.projectId ?? null, resourceFor: (source, scope) => findSourceResource(resourceRows, workspaceId, need.projectId, source, scope)?.id ?? null },
              })
            : createPlannedInformationProvider({ evidence: deps.evidence, workspaceId, demand, available: deps.truthSources.available }))
        : createNoInformationProvider(),
      { subjectType: "REQUIREMENT", subjectId: target.id },
    )),
  };

  // RR-10 — the real NTU -> Evidence -> Verification -> Requirement/Need
  // closure. `driveNeedToCompletion` (PR52) is the exact real driver
  // `packages/loop`'s own `golden-path-launch-readiness.test.ts` already
  // proved end-to-end; this `onFormWork` handler is the first real,
  // generic (non-hand-authored) implementation of the seam it leaves
  // open — every real decision inside one cycle (RUN_R/RUN_B/RUN_I,
  // FORM_WORK, VERIFY_REQUIREMENT, VERIFY_NEED, COMPLETE_NEED) remains
  // exactly the scheduler's own, unmodified logic. Real Evidence
  // produced by `formWork`'s own NTU dispatch (RR-08) is what a
  // re-entered RUN_I call actually sees, and `verifyRequirement`
  // (already real, PR28) is what decides — from that real Evidence,
  // never from an NTU run's own completion claim — whether the
  // Requirement genuinely earned VERIFIED. "NTU COMPLETED !=
  // REQUIREMENT VERIFIED != NEED COMPLETE" is structural here because
  // this handler never transitions anything itself; it only dispatches
  // real Work and returns.
  const workFormations: WorkFormationResult[] = [];
  const loopOptions = orch?.maxOpsPerTick ? { maxIterations: orch.maxOpsPerTick } : undefined;
  // INTEL-5 proof mode: stop at the FORM_WORK readiness boundary — the terminal result IS the outcome; no Work is compiled.
  const jdeps = orch ? justifiedDeps(deps) : undefined;
  let justifiedWork: JustifiedWorkResult | undefined;
  // REAL-5B-S: with founder review required, NO Work is compiled or dispatched until the founder has reviewed the CURRENT interpretation. R, B and I still run (they only reason and observe).
  const founderReviewed = !traceEvents || (await workMayProceed({ needs: deps.needs, requirements: deps.requirements, events: traceEvents }, need.workspaceId, need.id));
  const result = orch && (orch.formWork === false || jdeps)
    ? await (async () => {
        // INTEL-7: with orchestration, FORM_WORK is a boundary handled ONCE by the justified-formation gate (no legacy R-driven allocation, no NTU dispatch, no re-entry). formWork:false stops before it.
        const visibleSched: SchedulerDeps = { ...demandAware, work: { listWorkNodesByRequirement: async (id) => (await demandAware.work.listWorkNodesByRequirement(id)).filter((n) => n.validity !== "RECOMPILE" && n.validity !== "CANCEL") } };
        const r = await runSchedulerLoop(visibleSched, ports, { needId: need.id, requirementId: target.id }, loopOptions);
        if (r.terminationReason === "FORM_WORK" && orch.formWork !== false && jdeps && founderReviewed) {
          const all = await deps.requirements.listByNeed(need.id);
          const readiness = await readinessFor(deps, (await deps.needs.getById(need.id)) ?? need, all);
          justifiedWork = await formJustifiedWork(jdeps, need.id, { readiness });
        }
        return r;
      })()
    : await driveNeedToCompletion(demandAware, ports, { needId: need.id, requirementId: target.id }, async (formNeedId, formRequirementId) => {
    if (!founderReviewed) return;
    const workFormation = await formWork(
      {
        needs: deps.needs,
        requirements: deps.requirements,
        evidence: deps.evidence,
        work: deps.work,
        taskCapsules: deps.taskCapsules,
        ntuRuns: deps.ntuRuns,
        decisionQueue: deps.decisionQueue,
        openLoops: deps.openLoops,
        reasoningProvider: deps.reasoningProvider,
        providerInvocations: deps.providerInvocations,
        authorizedRoot: deps.authorizedRoot,
        ...(deps.ntuPlanning ? { ntuPlanning: deps.ntuPlanning } : {}),
        scheduler: deps.scheduler,
      },
      formNeedId,
      formRequirementId,
    );
    workFormations.push(workFormation);
  }, loopOptions);

  // RR-10B — Learning Return. Only ever reached for a real, genuinely
  // VERIFIED completion — never for ASK_USER/WAIT/NO_PROGRESS/
  // STALE_STATE/COGNITION_BUDGET_EXHAUSTED, and never for a
  // verification that FAILED along the way (the loop above would not
  // have reached COMPLETED). "Successful Task without a verified
  // outcome does not create success learning" is structural here: this
  // call site is the only place that exists.
  let learningReturn: LearningReturnResult | undefined;
  if (result.terminationReason === "COMPLETED" && deps.learningCandidates) {
    const finalEvidence = await deps.evidence.listBySubject("REQUIREMENT", target.id);
    learningReturn = await recordLearningFromOutcome(
      { learningCandidates: deps.learningCandidates },
      need,
      target,
      finalEvidence.map((row) => row.id),
    );
  }

  return {
    needId: need.id,
    kind: "SCHEDULED",
    result,
    requirementsFormed: requirementsFormed > 0 ? requirementsFormed : undefined,
    workFormations,
    learningReturn,
    coverage: lastCoverage,
    orchestrationTrace: orch ? trace : undefined,
    justifiedWork,
  };
}
