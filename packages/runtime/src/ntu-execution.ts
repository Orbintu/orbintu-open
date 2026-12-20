import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { EvidenceRepository, NTURunRepository, NTURunRow, NeedRepository, RequirementRepository, TaskCapsuleRepository, TaskCapsuleRow, WorkNodeRow, WorkRepository } from "@orbintu/db";
import { TaskCapsuleContractSchema, type TaskCapsuleContract } from "@orbintu/domain";
import { authorizeAndConsumeExecutionGrant, GrantDeniedError } from "@orbintu/orbi-core";
import { revalidateWork, type JustifiedWorkDeps } from "./justified-work.js";
import { findValidGrant, protectedActionOf, requestHumanReview } from "./human-decisions.js";
import { loadCoverageTopology } from "./coverage.js";
import { findSourceResource } from "./real-resources.js";
import { observeAndIngest, type LedgerDeps } from "./observation-ledger.js";
import { assessDiff, authorizedPathsOf, SandboxError, type DiffSummary, type SandboxConfig, type SandboxEnvironment } from "./sandbox.js";
import { createLocalDevProvider, type ExecuteResult, type ExecutionEnvironmentProvider } from "./execution-provider.js";
import { applyTruthConsequence, assessTruth, planSource, type InformationDemand, type RegisteredCommand } from "./truth.js";

/**
 * INTEL-8 — bounded NTU execution + independent verification.
 *
 * A TaskCapsule existing never authorizes execution: every dispatch passes
 * the pre-dispatch gate against CURRENT canonical state (INTEL-7 work
 * validity is recomputed first). NTU selects a REGISTERED capability by the
 * capsule's capability requirement (never a vendor, never a fallback,
 * never text from a model). Task completion is only a CLAIM: it is
 * recorded as NTU events and nothing else; the Requirement can only change
 * through the verification contract's own independent observation
 * (INTEL-3 truth path → Evidence → `verifyRequirement`). Nothing here
 * completes a Need.
 */
export interface CommandRunResult { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; durationMs: number; outputOverflow?: boolean; cancelled?: boolean }
export type CommandRunner = (root: string, command: RegisteredCommand, timeoutMs: number) => Promise<CommandRunResult>;

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 200_000;
const SUMMARY_CHARS = 1_500;
const DEFAULT_MAX_ATTEMPTS = 3;

/** Registered commands only: fixed executable + args (no shell, no interpolation), exact cwd root, allowlisted environment, hard timeout, capped output. */
export const defaultCommandRunner: CommandRunner = (root, command, timeoutMs) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const child = execFile(command.file, [...command.args], { cwd: root, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, shell: false, env: { PATH: process.env.PATH ?? "" } }, (error, stdout, stderr) => {
      const killed = Boolean(error && (error as { killed?: boolean }).killed);
      const code = error ? ((error as { code?: unknown }).code) : 0;
      resolve({ exitCode: typeof code === "number" ? code : error ? null : 0, stdout: String(stdout), stderr: String(stderr), timedOut: killed, durationMs: Date.now() - started });
    });
    child.on("error", reject);
  });

/** Bounded, secret-light summary: truncated, and any line that looks credential-bearing is dropped. */
export function summarizeOutput(text: string): string {
  const kept = text.split(/\r?\n/).filter((l) => !/(secret|token|passw(or)?d|api[_-]?key|authorization)/i.test(l)).join("\n");
  return kept.length > SUMMARY_CHARS ? `${kept.slice(0, SUMMARY_CHARS)}…[truncated]` : kept;
}

/**
 * REAL-3: when present, machine Work executes ONLY inside a disposable
 * ExecutionEnvironment materialized from the authorized source's exact commit —
 * never in the source checkout. The environment is bound to the capsule, its
 * changes are measured against the baseline (not the executor's word), and the
 * independent verification observes the ENVIRONMENT.
 */
export interface SandboxExecution {
  config: SandboxConfig;
  /**
   * REAL-4S: WHO provides the environment. Absent = the local development provider (application-level containment). Everything below talks to this
   * interface; nothing here knows whether it is a directory, an OS sandbox, a container or a VM.
   */
  provider?: ExecutionEnvironmentProvider;
  /** Delete the environment once its capsule is independently VERIFIED. Default false (retained until it expires, for debugging/recovery). */
  cleanupOnVerified?: boolean;
  /** The source repository must be a registered, AVAILABLE Resource for the Need's Project. Default true. */
  requireSourceResource?: boolean;
  /** Test/operator hook for cancelling an in-flight command (best effort: the process group is killed). */
  signal?: AbortSignal;
}

const providerOf = (sandbox: SandboxExecution): ExecutionEnvironmentProvider => sandbox.provider ?? createLocalDevProvider(sandbox.config);

export interface NtuExecutionDeps {
  justified: JustifiedWorkDeps;
  /** The workspace this executor serves; a capsule of any other workspace is never dispatched. */
  workspaceId: string;
  needs: Pick<NeedRepository, "getById">;
  requirements: Pick<RequirementRepository, "getById" | "updateWithVersion" | "listByNeed">;
  taskCapsules: Pick<TaskCapsuleRepository, "getById" | "listByNeed" | "listByRequirement" | "setValidity">;
  work: Pick<WorkRepository, "getWorkNodeById" | "setWorkNodeValidity" | "listWorkNodesByRequirement">;
  ntuRuns: Pick<NTURunRepository, "createAttempt" | "finish" | "appendEvent" | "listEvents" | "listByTaskCapsule">;
  evidence: Pick<EvidenceRepository, "create" | "getById" | "listBySubject"> & Partial<Pick<EvidenceRepository, "createIdempotent">>;
  runCommand?: CommandRunner;
  now?: () => Date;
  maxAttempts?: number;
  /** Test-only crash injection: throws to simulate a process dying at that point. */
  faults?: { afterRunCreated?: () => void; afterEnvironment?: () => void; afterCommand?: () => void; afterDiff?: () => void; afterCompletedEvent?: () => void; afterEvidence?: () => void; beforeDestroy?: () => void };
  /** REAL-3 (optional): isolated execution. Absent = the pre-REAL-3 INTEL-8 behavior (registered command in the configured root). */
  sandbox?: SandboxExecution;
}

export type DispatchDecision =
  | { dispatch: true; node: WorkNodeRow; capsule: TaskCapsuleRow; contract: TaskCapsuleContract; capabilityRef: string; command: RegisteredCommand; root: string; attempt: number; staleRunIds: string[] }
  | { dispatch: false; reason: string; resume?: "VERIFY" };

// WAITING_USER: the person owes an answer elsewhere; independent, already-authorized machine Work may still run. WAITING_INFORMATION/BLOCKED are asleep and never dispatch.
const ACTIVE_NEED = ["UNDERSTANDING", "READY_FOR_WORK", "EXECUTING", "WAITING_USER"];

/** The pre-dispatch gate. Reads canonical state fresh; recomputes Work validity first. */
export async function evaluateDispatch(deps: NtuExecutionDeps, capsuleId: string): Promise<DispatchDecision> {
  const no = (reason: string, resume?: "VERIFY"): DispatchDecision => ({ dispatch: false, reason, resume });
  const capsule0 = await deps.taskCapsules.getById(capsuleId);
  if (!capsule0) return no("CAPSULE_NOT_FOUND");
  if (capsule0.owner !== "NTU" && capsule0.owner !== "SHARED") return no("NOT_MACHINE_WORK");
  if (!capsule0.workNodeId) return no("NO_WORK_NODE");
  const node0 = await deps.work.getWorkNodeById(capsule0.workNodeId);
  if (!node0) return no("NO_WORK_NODE");
  if (node0.requirementId !== capsule0.requirementId) return no("CAPSULE_WORK_MISMATCH");
  const parsed = TaskCapsuleContractSchema.safeParse(capsule0.compiledContract);
  if (!parsed.success) return no("INVALID_OR_MISSING_CONTRACT");
  const contract = parsed.data;
  if (contract.purposeLineage.requirementId !== capsule0.requirementId || contract.purposeLineage.needId !== capsule0.needId) return no("CONTRACT_LINEAGE_MISMATCH");

  const need = await deps.needs.getById(capsule0.needId);
  if (!need || !ACTIVE_NEED.includes(need.status)) return no("NEED_NOT_ACTIVE");
  if (need.workspaceId !== deps.workspaceId) return no("CROSS_WORKSPACE");

  // Already executed successfully? Never repeat the side effect: resume verification instead.
  let runs = await deps.ntuRuns.listByTaskCapsule(capsuleId);
  // Reconcile from persisted events: a run whose terminal event was recorded before the process died is finished, not re-executed.
  for (const run of runs.filter((r) => r.status === "STARTED")) {
    const events = await deps.ntuRuns.listEvents(run.id);
    if (events.some((e) => e.type === "COMPLETED")) await deps.ntuRuns.finish(run.id, "COMPLETED", { resultSummary: "Reconciled from the recorded COMPLETED event after an interruption" });
    else if (events.some((e) => e.type === "FAILED")) await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "RECONCILED_FAILURE", resultSummary: "Reconciled from the recorded FAILED event after an interruption" });
  }
  runs = await deps.ntuRuns.listByTaskCapsule(capsuleId);
  if (runs.some((r) => r.status === "COMPLETED")) return no("ALREADY_EXECUTED", "VERIFY");

  const requirement = await deps.requirements.getById(capsule0.requirementId);
  if (!requirement || (requirement.status !== "UNSATISFIED" && requirement.status !== "PARTIAL")) {
    await revalidateWork(deps.justified, need.id);
    return no(`REQUIREMENT_NOT_ACTIONABLE:${requirement?.status ?? "MISSING"}`);
  }

  // Current validity (semantic state, frontier, supplier, sufficiency, approval) — recomputed, never trusted from compile time.
  await revalidateWork(deps.justified, need.id);
  const node = (await deps.work.getWorkNodeById(node0.id))!;
  const capsule = (await deps.taskCapsules.getById(capsuleId))!;
  if (node.validity !== "VALID") return no(`WORK_${node.validity}:${node.validityReason ?? ""}`);
  if (capsule.validity !== "VALID") return no(`CAPSULE_${capsule.validity}`);
  let approvalGranted = contract.approvalGate?.satisfied === true;
  if (contract.approvalGate?.required && !contract.approvalGate.satisfied) {
    // Approval is an explicit person's grant for THIS capsule, checked now — never a flag set at compile time.
    const grant = deps.justified.approvals ? await findValidGrant(deps.justified.approvals, capsule, contract, (deps.now ?? (() => new Date()))()) : undefined;
    if (!grant) return no("APPROVAL_NOT_GRANTED");
    approvalGranted = true;
  }

  const truth = deps.justified.orch.truth;
  const vc = contract.verificationContract;
  if (vc.method === "SYSTEM_VALIDATION") {
    const entryId = vc.sourceRef?.startsWith("truth:") ? vc.sourceRef.slice(6) : undefined;
    const entry = truth?.entries.find((e) => e.id === entryId);
    const plan = entry ? planSource({ requirementId: requirement.id, question: "", kind: entry.kind, requiresCurrentState: true, scope: entry.scope }, truth!.available) : undefined;
    if (!entry || plan?.kind !== "SELECTED_SOURCE") return no("VERIFICATION_NOT_FEASIBLE");
  }

  // Capability: chosen by REGISTERED capability requirement; no fallback, no vendor, no model text.
  const req = contract.capabilityRequirements.find((c) => c.kind === "REGISTERED_COMMAND" && c.ref?.startsWith("command:"));
  if (!req?.ref) return no("NO_EXECUTABLE_CAPABILITY_REQUIREMENT");
  const scope = req.ref.slice("command:".length);
  const command = truth?.available.buildTest?.commands[scope];
  const root = truth?.available.buildTest?.root;
  if (!command || !root) return no("CAPABILITY_NOT_REGISTERED");
  if (contract.prohibitedActions.includes(`capability:${req.ref}`)) return no("PROHIBITED_BY_CAPSULE");
  // REAL-3: OBSERVE != EXECUTE. A command registered only to observe reality is never machine Work; in a sandbox only an explicit EXECUTE registration runs.
  if (command.effectClass === "OBSERVE") return no("NOT_AN_EXECUTE_CAPABILITY");
  if (deps.sandbox && command.effectClass !== "EXECUTE") return no("EXECUTE_CLASS_REQUIRED");
  if (deps.sandbox) {
    // REAL-4S: an environment that already exists for this capsule must be bound to THIS Need, Project, capability and provider — never reused across them.
    const existing = await providerOf(deps.sandbox).resolve(capsuleId).catch(() => undefined);
    if (existing && (existing.workspaceId !== need.workspaceId || (existing.projectId ?? null) !== (need.projectId ?? null) || !existing.capabilitySet.includes(req.ref))) return no("ENVIRONMENT_BINDING_MISMATCH");
  }
  if (deps.sandbox && deps.sandbox.requireSourceResource !== false) {
    const resources = await deps.justified.orch.coverage.resources.listByWorkspace(need.workspaceId);
    const source = findSourceResource(resources, need.workspaceId, need.projectId, "REPOSITORY");
    if (!source) return no("SOURCE_RESOURCE_NOT_REGISTERED");
    if (source.availability === "UNAVAILABLE") return no("SOURCE_RESOURCE_UNAVAILABLE");
  }

  // Permission: current Policy Charter, not the permission recorded at compile time.
  const topology = await loadCoverageTopology(deps.justified.orch.coverage, need.workspaceId, need.projectId, truth);
  const atomType = (node.compiledFrom as { atomKey?: string } | null)?.atomKey?.split(":")[0] ?? "EXECUTION";
  for (const action of [`USE_CAPABILITY:${req.ref}`, `MACHINE_EXECUTE:${atomType}`]) {
    const verdict = topology.permissionFor?.(action) ?? "ALLOW";
    // REQUIRE_APPROVAL is satisfied by the person's explicit, valid grant for this exact capsule; DENY (and any other verdict) never is.
    if (verdict === "ALLOW" || (verdict === "REQUIRE_APPROVAL" && approvalGranted)) continue;
    return no("PERMISSION_NOT_GRANTED");
  }

  // Attempt identity / recovery from persisted state only.
  const now = (deps.now ?? (() => new Date()))().getTime();
  const grace = (command.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 5_000;
  const staleRunIds: string[] = [];
  for (const run of runs.filter((r) => r.status === "STARTED")) {
    if (now - run.startedAt.getTime() < grace) return no("ATTEMPT_IN_PROGRESS");
    const events = await deps.ntuRuns.listEvents(run.id);
    const started = events.some((e) => e.type === "STARTED");
    // No STARTED event: the capability never began — safe. Otherwise the side effect is unknown: only re-run if declared idempotent.
    if (started && !command.idempotent) return no("INTERRUPTED_NON_IDEMPOTENT_ATTEMPT");
    staleRunIds.push(run.id);
  }
  const failedScope = runs.some((r) => r.errorClass === "TASK_SCOPE_WRONG");
  if (failedScope && node.validity === "VALID") return no("TASK_SCOPE_WRONG_AWAITING_REASONING");
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  if (runs.length >= maxAttempts) return no("MAX_ATTEMPTS_REACHED");
  const attempt = runs.reduce((m, r) => Math.max(m, r.attempt), 0) + 1;
  return { dispatch: true, node, capsule, contract, capabilityRef: req.ref, command, root, attempt, staleRunIds };
}

export type ExecutionOutcome =
  | { kind: "NOT_DISPATCHED"; capsuleId: string; reason: string; resume?: "VERIFY" }
  | { kind: "LOST_RACE"; capsuleId: string }
  | { kind: "TASK_SCOPE_WRONG"; capsuleId: string; run: NTURunRow; missing: readonly string[] }
  | { kind: "EXECUTED"; capsuleId: string; run: NTURunRow; claim: "COMPLETED" | "FAILED"; errorClass?: string; exitCode: number | null };

async function emitOnce(deps: NtuExecutionDeps, run: NTURunRow, type: "STARTED" | "OBSERVATION" | "COMPLETED" | "FAILED" | "BLOCKED" | "TASK_SCOPE_WRONG", description?: string, payload?: Record<string, unknown>) {
  const existing = await deps.ntuRuns.listEvents(run.id);
  if (existing.some((e) => e.type === type)) return;
  await deps.ntuRuns.appendEvent({ ntuRunId: run.id, taskCapsuleId: run.taskCapsuleId, type, description: description ?? null, payload: payload ?? null, occurredAt: (deps.now ?? (() => new Date()))().toISOString() });
}

export async function executeTaskCapsule(deps: NtuExecutionDeps, capsuleId: string): Promise<ExecutionOutcome> {
  const d = await evaluateDispatch(deps, capsuleId);
  if (!d.dispatch) return { kind: "NOT_DISPATCHED", capsuleId, reason: d.reason, resume: d.resume };

  // Interrupted attempts recorded as such before a new attempt begins.
  for (const id of d.staleRunIds) await deps.ntuRuns.finish(id, "ABORTED", { errorClass: "INTERRUPTED", resultSummary: "Attempt interrupted before completion; recovered from persisted state" });

  const { run, created } = await deps.ntuRuns.createAttempt({ taskCapsuleId: capsuleId, workNodeId: d.node.id, attempt: d.attempt, capabilityRef: d.capabilityRef });
  if (!created) return { kind: "LOST_RACE", capsuleId };
  deps.faults?.afterRunCreated?.();

  // A protected action consumes its single-use grant exactly once, by the tick that owns the attempt.
  if (d.contract.approvalGate?.required && !d.contract.approvalGate.satisfied && deps.justified.approvals) {
    const grant = await findValidGrant(deps.justified.approvals, d.capsule, d.contract, (deps.now ?? (() => new Date()))());
    const action = protectedActionOf(d.capsule, d.contract);
    try {
      if (!grant || !action) throw new GrantDeniedError("no valid grant at execution time");
      await authorizeAndConsumeExecutionGrant({ executionGrants: deps.justified.approvals.executionGrants }, grant.id, { actionClass: grant.scope.actionClass, needRef: d.capsule.needId, requirementRef: d.capsule.requirementId, taskCapsuleRef: d.capsule.id, resourceRefs: action.resources, operation: action.operation, currentStateVersion: d.capsule.stateVersion, now: (deps.now ?? (() => new Date()))() });
    } catch (error) {
      if (!(error instanceof GrantDeniedError)) throw error;
      await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "GRANT_DENIED", resultSummary: error.message });
      return { kind: "NOT_DISPATCHED", capsuleId, reason: "APPROVAL_NOT_GRANTED" };
    }
  }

  // REAL-3: the environment exists before anything is checked or run, so the Task's assumptions are checked against IT, never the source checkout.
  let environment: SandboxEnvironment | undefined;
  const provider = deps.sandbox ? providerOf(deps.sandbox) : undefined;
  if (deps.sandbox && provider) {
    const resources = await deps.justified.orch.coverage.resources.listByWorkspace(deps.workspaceId);
    const needRow = await deps.needs.getById(d.capsule.needId);
    const source = findSourceResource(resources, deps.workspaceId, needRow?.projectId ?? null, "REPOSITORY");
    environment = await provider.create({ capsuleId: capsuleId, workspaceId: deps.workspaceId, projectId: needRow?.projectId ?? null, resourceId: source?.id ?? null, capabilitySet: [d.capabilityRef] });
    await recordEnvironment(deps, environment, "CREATED", { allowedPaths: authorizedPathsOf(d.command), capsuleId });
    deps.faults?.afterEnvironment?.();
  }
  const workRoot = environment?.rootPath ?? d.root;

  // The Task's scope assumptions are checked before anything runs; if they are wrong, control returns to ORBI — NTU never broadens the assignment.
  const missing: string[] = [];
  for (const rel of d.command.requires?.fileExists ?? []) {
    const target = path.resolve(workRoot, rel);
    if (!(target === workRoot || target.startsWith(workRoot + path.sep))) { missing.push(rel); continue; }
    try { await stat(target); } catch { missing.push(rel); }
  }
  if (missing.length > 0) {
    await emitOnce(deps, run, "TASK_SCOPE_WRONG", "The Task's scope assumptions do not hold; returning to ORBI for re-reasoning", { missing });
    const finished = await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "TASK_SCOPE_WRONG", resultSummary: `Missing assumed files: ${missing.join(", ")}` });
    await deps.work.setWorkNodeValidity(d.node.id, "RECOMPILE", "TASK_SCOPE_WRONG");
    await deps.taskCapsules.setValidity(capsuleId, "RECOMPILE");
    return { kind: "TASK_SCOPE_WRONG", capsuleId, run: finished, missing };
  }

  await emitOnce(deps, run, "STARTED", `Executing registered capability ${d.capabilityRef}${environment ? ` in environment ${environment.environmentId}` : ""}`);
  const timeoutMs = d.command.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let result: CommandRunResult;
  if (deps.sandbox?.signal?.aborted) {
    // Cancelled/revoked before anything started: no process, no write. (Once a child is running, cancellation is best-effort: its process group is killed.)
    await emitOnce(deps, run, "FAILED", "Cancelled before the capability started", { cancelled: true });
    const cancelled = await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "CANCELLED", resultSummary: "cancelled before start" });
    return { kind: "EXECUTED", capsuleId, run: cancelled, claim: "FAILED", errorClass: "CANCELLED", exitCode: null };
  }
  if (environment && provider) {
    try {
      await recordEnvironment(deps, environment, "RUNNING", { capsuleId, runId: run.id });
      const limits = { timeoutMs };
      result = d.command.fileEdit ? await provider.applyFileEdit(environment, d.command, { signal: deps.sandbox?.signal, limits })
        : (deps.runCommand ? await deps.runCommand(environment.rootPath, d.command, timeoutMs) : await provider.execute(environment, d.command, { signal: deps.sandbox?.signal, limits }));
    } catch (error) {
      // A refused write/command is a mechanical fact about scope: nothing ran, nothing changed, control returns to ORBI.
      if (!(error instanceof SandboxError)) throw error;
      await emitOnce(deps, run, "TASK_SCOPE_WRONG", `The capability was refused: ${error.message}`, { refused: error.message });
      const finished = await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "TASK_SCOPE_WRONG", resultSummary: error.message });
      await deps.work.setWorkNodeValidity(d.node.id, "RECOMPILE", "TASK_SCOPE_WRONG");
      await deps.taskCapsules.setValidity(capsuleId, "RECOMPILE");
      return { kind: "TASK_SCOPE_WRONG", capsuleId, run: finished, missing: [error.message] };
    }
  } else {
    result = await (deps.runCommand ?? defaultCommandRunner)(d.root, d.command, timeoutMs);
  }
  deps.faults?.afterCommand?.();

  // REAL-3: what actually changed is MEASURED from the environment against its baseline — never taken from the executor's report.
  let diff: DiffSummary | undefined;
  if (environment) {
    diff = await provider!.diff(environment);
    deps.faults?.afterDiff?.();
    const verdict = assessDiff(diff, d.command);
    if (!verdict.ok) {
      await emitOnce(deps, run, "OBSERVATION", "Observed environment changes (rollback was NOT performed)", { observation: "FILE_CHANGED", environmentId: environment.environmentId, baseRevision: environment.baseRevision, changes: diff.changed.map(compactChange), authorized: authorizedPathsOf(d.command) });
      await emitOnce(deps, run, "TASK_SCOPE_WRONG", "The observed changes exceed the capsule's authorized scope; returning to ORBI — NTU does not widen its own scope", { violations: verdict.violations });
      const finished = await deps.ntuRuns.finish(run.id, "FAILED", { errorClass: "TASK_SCOPE_WRONG", resultSummary: verdict.violations.join("; ").slice(0, 500) });
      await deps.work.setWorkNodeValidity(d.node.id, "RECOMPILE", "TASK_SCOPE_WRONG");
      await deps.taskCapsules.setValidity(capsuleId, "RECOMPILE");
      return { kind: "TASK_SCOPE_WRONG", capsuleId, run: finished, missing: verdict.violations };
    }
  }

  await emitOnce(deps, run, "OBSERVATION", "Executor-reported command result (a claim, not verification)", {
    capability: d.capabilityRef, exitCode: result.exitCode, timedOut: result.timedOut, durationMs: result.durationMs, stdout: summarizeOutput(result.stdout), stderr: summarizeOutput(result.stderr),
    ...(result.outputOverflow ? { outputOverflow: true } : {}), ...(result.cancelled ? { cancelled: true } : {}),
    ...(environment && diff ? { observation: "FILE_CHANGED", environmentId: environment.environmentId, baseRevision: environment.baseRevision, changes: diff.changed.map(compactChange), rollbackPerformed: false } : {}),
  });
  const ok = !result.timedOut && !result.outputOverflow && !result.cancelled && !(result as ExecuteResult).limitExceeded && result.exitCode === 0;
  const limit = (result as ExecuteResult).limitExceeded;
  const errorClass = ok ? undefined : limit ? `LIMIT_${limit}` : result.timedOut ? "TIMEOUT" : result.outputOverflow ? "OUTPUT_LIMIT" : result.cancelled ? "CANCELLED" : "NONZERO_EXIT";
  await emitOnce(deps, run, ok ? "COMPLETED" : "FAILED", ok ? "Executor reports the command completed" : `Executor reports failure: ${errorClass}`, { exitCode: result.exitCode });
  deps.faults?.afterCompletedEvent?.();
  const finished = await deps.ntuRuns.finish(run.id, ok ? "COMPLETED" : "FAILED", { errorClass, resultSummary: `exit=${result.exitCode} timedOut=${result.timedOut} durationMs=${result.durationMs}` });
  return { kind: "EXECUTED", capsuleId, run: finished, claim: ok ? "COMPLETED" : "FAILED", errorClass, exitCode: result.exitCode };
}

function compactChange(c: { path: string; kind: string; beforeSha256?: string; afterSha256?: string; beforeBytes?: number; afterBytes?: number }) {
  return { path: c.path, kind: c.kind, beforeSha256: c.beforeSha256?.slice(0, 16), afterSha256: c.afterSha256?.slice(0, 16), beforeBytes: c.beforeBytes, afterBytes: c.afterBytes };
}

/** Append-only record of an environment's lifecycle (paths only; never contents or credentials). */
async function recordEnvironment(deps: NtuExecutionDeps, env: SandboxEnvironment, state: "CREATED" | "RUNNING" | "EXECUTED" | "FAILED" | "CLEANED", extra: Record<string, unknown> = {}): Promise<void> {
  const events = deps.justified.orch.events;
  await events.createIdempotent({
    workspaceId: deps.workspaceId, type: EXECUTION_ENVIRONMENT_EVENT, source: "SYSTEM", description: `Execution environment ${env.environmentId} ${state}`,
    payload: { state, environmentId: env.environmentId, workspaceId: env.workspaceId, projectId: env.projectId, resourceId: env.resourceId, baseRevision: env.baseRevision, createdAt: env.createdAt, expiresAt: env.expiresAt, permissions: env.permissions, networkPolicy: env.networkPolicy, capabilitySet: env.capabilitySet, ...(env.provider ? { provider: env.provider } : {}), ...extra },
    provenance: { source: "SYSTEM", sourceRef: "execution:environment", capturedAt: (deps.now ?? (() => new Date()))().toISOString() },
    idempotencyKey: `exec-env:${env.environmentId}:${state}${typeof extra.runId === "string" ? `:${extra.runId}` : ""}`, occurredAt: (deps.now ?? (() => new Date()))().toISOString(),
  });
}
export const EXECUTION_ENVIRONMENT_EVENT = "EXECUTION_ENVIRONMENT";

export type VerificationOutcome =
  | { kind: "NOT_EXECUTED"; capsuleId: string }
  | { kind: "VERIFIED"; capsuleId: string; evidenceId: string }
  | { kind: "NOT_VERIFIED"; capsuleId: string; truthState: string; evidenceId?: string }
  | { kind: "NEEDS_REVIEW"; capsuleId: string; method: string; reviewKey?: string };

/**
 * Independent verification of an executed capsule. It never reads the
 * executor's claim as evidence: it re-observes reality through the
 * verification contract's registered truth source and lets
 * `verifyRequirement` decide. Restart-safe: the observation is looked up by
 * run identity before it is repeated, and the consequence is recomputed.
 */
export async function verifyTaskCapsule(deps: NtuExecutionDeps, capsuleId: string): Promise<VerificationOutcome> {
  const capsule = await deps.taskCapsules.getById(capsuleId);
  if (!capsule) return { kind: "NOT_EXECUTED", capsuleId };
  const runs = await deps.ntuRuns.listByTaskCapsule(capsuleId);
  const run = [...runs].reverse().find((r) => r.status === "COMPLETED");
  if (!run) return { kind: "NOT_EXECUTED", capsuleId };
  const parsed = TaskCapsuleContractSchema.safeParse(capsule.compiledContract);
  if (!parsed.success) return { kind: "NEEDS_REVIEW", capsuleId, method: "INVALID_CONTRACT" };
  const vc = parsed.data.verificationContract;
  if (vc.method === "HUMAN_REVIEW") {
    // The machine prepared something a person must judge: one durable review request (and Decision), never a fabricated review.
    const workspaceId = (await deps.needs.getById(capsule.needId))?.workspaceId;
    const review = workspaceId ? await requestHumanReview({ events: deps.justified.orch.events, decisionQueue: deps.justified.decisionQueue }, workspaceId, capsule, run.id, capsule.title) : undefined;
    return { kind: "NEEDS_REVIEW", capsuleId, method: vc.method, reviewKey: review?.reviewKey };
  }
  if (vc.method !== "SYSTEM_VALIDATION") return { kind: "NEEDS_REVIEW", capsuleId, method: vc.method };

  const truth = deps.justified.orch.truth;
  const entry = truth?.entries.find((e) => `truth:${e.id}` === vc.sourceRef);
  const requirement = await deps.requirements.getById(capsule.requirementId);
  const workspaceId = (await deps.needs.getById(capsule.needId))?.workspaceId ?? "";
  if (!truth || !entry || !requirement || !workspaceId) return { kind: "NEEDS_REVIEW", capsuleId, method: "SOURCE_UNAVAILABLE" };

  const need = await deps.needs.getById(capsule.needId);
  const demand: InformationDemand = { requirementId: requirement.id, question: `Verify: ${capsule.title}`, kind: entry.kind, requiresCurrentState: true, scope: entry.scope, ...(entry.surface ? { surface: entry.surface } : {}), ...(entry.expect ? { expect: entry.expect } : {}) };

  // REAL-3: in sandbox mode the independent observer looks at the ENVIRONMENT (never the source checkout), and re-measures the diff itself.
  let available = truth.available;
  let environment: SandboxEnvironment | undefined;
  if (deps.sandbox) {
    try { environment = await providerOf(deps.sandbox).resolve(capsuleId); } catch { return { kind: "NEEDS_REVIEW", capsuleId, method: "ENVIRONMENT_MISSING" }; }
    const scope = parsed.data.capabilityRequirements.find((c) => c.kind === "REGISTERED_COMMAND" && c.ref?.startsWith("command:"))?.ref?.slice("command:".length);
    const command = scope ? truth.available.buildTest?.commands[scope] : undefined;
    if (command) {
      const verdict = assessDiff(await providerOf(deps.sandbox).diff(environment), command);
      if (!verdict.ok) return { kind: "NOT_VERIFIED", capsuleId, truthState: "UNAUTHORIZED_CHANGE" };
    }
    available = { ...(truth.available.buildTest ? { buildTest: { ...truth.available.buildTest, root: environment.rootPath } } : {}), file: { root: environment.rootPath }, sandboxFile: { root: environment.rootPath } };
  }
  const plan = planSource(demand, available);
  if (plan.kind !== "SELECTED_SOURCE") return { kind: "NEEDS_REVIEW", capsuleId, method: "SOURCE_UNAVAILABLE" };

  const prefix = `verify:${run.id}#`;
  let rows = await deps.evidence.listBySubject("REQUIREMENT", requirement.id);
  let ours = rows.find((r) => r.provenanceSourceRef?.startsWith(prefix));
  if (!ours) {
    const events = deps.justified.orch.events;
    const result = await observeAndIngest(
      { evidence: deps.evidence, workspaceId, ...(events ? { ledger: { events, projectId: need?.projectId ?? null, now: deps.now } } : {}) },
      demand, plan, available, { sourceRef: `verify:${run.id}` },
    );
    // An observer that could not establish anything leaves NO evidence: the claim stays a claim.
    if (!result.row) return { kind: "NOT_VERIFIED", capsuleId, truthState: "OBSERVATION_FAILED" };
    ours = result.row;
    deps.faults?.afterEvidence?.();
    rows = await deps.evidence.listBySubject("REQUIREMENT", requirement.id);
  }
  const oursRow = ours;

  const assessment = assessTruth(demand, rows, (deps.now ?? (() => new Date()))());
  const current = (await deps.requirements.getById(requirement.id))!;
  // Re-verifying an already VERIFIED Requirement (a repeated tick / restart) must not re-walk its transitions; a contradiction still reopens it.
  const consequence = current.status === "VERIFIED" && assessment.state === "OBSERVED_SUPPORTS" ? { action: "NONE" as const } : await applyTruthConsequence({ evidence: deps.evidence, requirements: deps.requirements }, current, assessment);
  await revalidateWork(deps.justified, capsule.needId);
  if (consequence.action === "VERIFIED" || current.status === "VERIFIED") {
    if (environment && deps.sandbox?.cleanupOnVerified) {
      deps.faults?.beforeDestroy?.();
      await providerOf(deps.sandbox).destroy(environment.environmentId);
      await recordEnvironment(deps, { ...environment, cleanupState: "CLEANED" }, "CLEANED", { capsuleId });
    }
    return { kind: "VERIFIED", capsuleId, evidenceId: oursRow.id };
  }
  return { kind: "NOT_VERIFIED", capsuleId, truthState: assessment.state, evidenceId: oursRow.id };
}

export interface ExecutionPassResult { capsuleId: string; execution?: ExecutionOutcome; verification?: VerificationOutcome }

/** One tick of execution for a Need: dispatch every dispatchable capsule once, and verify every executed one. Safe to repeat. */
export async function runExecutionPass(deps: NtuExecutionDeps, needId: string): Promise<ExecutionPassResult[]> {
  const results: ExecutionPassResult[] = [];
  const capsules = await deps.taskCapsules.listByNeed(needId);
  for (const c of capsules.filter((c) => (c.owner === "NTU" || c.owner === "SHARED") && c.compiledContract)) {
    const execution = await executeTaskCapsule(deps, c.id);
    const shouldVerify = execution.kind === "EXECUTED" ? execution.claim === "COMPLETED" : execution.kind === "NOT_DISPATCHED" && execution.resume === "VERIFY";
    const verification = shouldVerify ? await verifyTaskCapsule(deps, c.id) : undefined;
    results.push({ capsuleId: c.id, execution, verification });
  }
  return results;
}
