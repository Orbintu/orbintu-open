import type { Repositories } from "@orbintu/db";
import { createExecutionProvider, decideExecutionPolicy, executionProviderReport, probeExecutionProvider, runPortfolioCycle, type ExecutionProviderId, type TruthSourcesResolver } from "@orbintu/runtime";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { replaySavedSignals } from "./signal-replay.js";
import type { JobLoopSchedulerOptions } from "./job-loop.js";

export interface PortfolioCycleLoopHandle {
  stop: () => void;
}

/**
 * RR-04/RR-05/RR-06 — the real caller for `runPortfolioCycle`
 * (`@orbintu/runtime`), the first production code path that ever
 * invokes Portfolio O / Need O / recursive R/B/I. Same "no busy
 * polling" discipline as `wake-loop.ts`: a bounded pass on a fixed
 * interval, nothing runs between ticks.
 *
 * Real, sequential per-workspace processing — never `Promise.all` over
 * every workspace at once, which would let one workspace's real R/B/I
 * calls (potentially live, once a credential is configured) contend
 * unbounded with every other workspace's for provider/database
 * capacity. A single workspace's failure is caught and logged; it
 * never aborts the rest of the sweep.
 */
export function startPortfolioCycleLoop(
  repos: Repositories,
  intervalMs: number,
  reasoningProvider: ReasoningProvider,
  /** RR-08, optional: the real, authorized filesystem root NTU-owned WorkNodes may be dispatched against. Omitting it (e.g. `NTU_AUTHORIZED_ROOT` unset) keeps every real TaskCapsule created without ever being automatically dispatched. */
  authorizedRoot?: string,
  /** INTEL-3C, optional: per-workspace registered truth sources (see `loadTruthRegistryFromEnv`). Omitted/unregistered workspaces keep the honest no-provider I. */
  truthSourcesFor?: TruthSourcesResolver,
  /** INTEL-5, optional: orchestration tuning (ops-per-tick ceiling; `formWork: false` stops at the readiness boundary). O always selects R/B/I from canonical state. */
  orchestrationOptions?: { maxOpsPerTick?: number; formWork?: boolean; /** INTEL-8: run bounded NTU execution + independent verification (registered commands only). Off unless enabled. */ executeWork?: boolean; /** REAL-3: the approved parent for disposable execution environments. With `executeWork` on, machine Work runs ONLY inside an environment materialized from the workspace's registered repository root. */ sandboxParent?: string; /** REAL-4S: "production" refuses anything but an OS-isolated provider (and ignores the host override); "development" (default) allows the local development provider. */ mode?: "production" | "development"; /** REAL-4S: which isolation provider to use (e.g. "macos-seatbelt"). */ isolationProvider?: string; /** REAL-3: explicit, discouraged legacy opt-in — run registered commands directly in the registered root (NOT a sandbox). Off by default: execution without a sandbox is refused. */ allowHostExecution?: boolean },
  /** BACKEND-04c (Phase 3F), optional: the same `JobLoopSchedulerOptions` `job-loop.ts`'s `NEED_REQUIREMENTS_FORM` handler already uses (see `apps/worker/index.ts`'s `schedulerOptionsFromEnv` — opt-in only via `ORBINTU_INFERENCE_MAX_ACTIVE_PER_*`). Every real R call this tick's `runPortfolioCycle` makes for a workspace goes through the real InferenceScheduler admission gate, `userId` resolved per-workspace from its real owner. Omit to keep the exact prior (unscheduled) behavior. */
  scheduler?: JobLoopSchedulerOptions,
): PortfolioCycleLoopHandle {
  const warned = new Set<string>();
  /**
   * REAL-3: fail closed. Machine Work is executed only in a disposable environment built from the workspace's registered repository root, under the approved
   * sandbox parent. Without those, execution is switched OFF for that workspace (logged once) — it never falls back to running in the primary checkout,
   * unless the operator explicitly opts into the legacy host mode.
   */
  const executionOptionsFor = async (workspaceId: string) => {
    const { sandboxParent, allowHostExecution, mode, isolationProvider, ...rest } = orchestrationOptions ?? {};
    if (!rest.executeWork) return rest;
    const registered = truthSourcesFor?.(workspaceId);
    const sourceRoot = registered?.available.repository?.root;
    const configured = isolationProvider as ExecutionProviderId | undefined;
    const available = configured ? await probeExecutionProvider(configured) : true;
    const decision = decideExecutionPolicy({
      mode: mode ?? "development", configuredProvider: configured, providerAvailable: available, report: configured ? executionProviderReport(configured) : undefined,
      sandboxParentConfigured: !!sandboxParent && !!sourceRoot && !registered?.projects, hostExecutionOverride: allowHostExecution === true,
    });
    if (decision.kind === "HOST_UNSAFE") return rest;
    if (decision.kind === "ISOLATED" && sandboxParent && sourceRoot) return { ...rest, sandbox: { config: { sourceRoot, parent: sandboxParent }, provider: createExecutionProvider(decision.providerId, { sourceRoot, parent: sandboxParent }) } };
    if (decision.kind === "DEV_LOCAL" && sandboxParent && sourceRoot) return { ...rest, sandbox: { config: { sourceRoot, parent: sandboxParent } } };
    // BLOCKED — never a silent move to the host. The reason is logged once per workspace.
    if (!warned.has(workspaceId)) {
      warned.add(workspaceId);
      console.warn(`[portfolio-cycle-loop] workspace ${workspaceId}: NTU execution DISABLED — ${decision.kind === "BLOCKED" ? decision.reason : "it needs ORBINTU_NTU_SANDBOX_PARENT and a registered repository root (per-Project sources are not supported for execution yet)"}; it will not run in the primary checkout`);
    }
    return { ...rest, executeWork: false };
  };

  // A tick that is still running when the next fires is skipped, never overlapped — overlapping cycles would re-run the same real observations/R calls against the same Needs.
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      let workspaces;
      try {
        workspaces = await repos.workspaces.listAll();
      } catch (error) {
        console.error("[portfolio-cycle-loop] failed to list workspaces", error);
        return;
      }

      for (const workspace of workspaces) {
        // REAL-4S: Signals saved while no intelligence was connected are picked up, oldest first, as soon as one is. Idempotent and restart-safe; a failure here never blocks the cycle.
        try { await replaySavedSignals(repos, reasoningProvider, workspace.id, scheduler); }
        catch (error) { console.error(`[portfolio-cycle-loop] workspace ${workspace.id}: saved-Signal replay failed`, error); }
        try {
          const result = await runPortfolioCycle(
            {
              needs: repos.needs,
              goals: repos.goals,
              projects: repos.projects,
              decisionQueue: repos.decisionQueue,
              requirements: repos.requirements,
              evidence: repos.evidence,
              work: repos.work,
              taskCapsules: repos.taskCapsules,
              ntuRuns: repos.ntuRuns,
              openLoops: repos.openLoops,
              skills: repos.skills,
              resources: repos.resources,
              capabilities: repos.capabilities,
              responsibilities: repos.responsibilities,
              waitConditions: repos.waitConditions,
              projectOperatingModels: repos.projectOperatingModels,
              reasoningProvider,
              providerInvocations: repos.providerInvocations,
              authorizedRoot,
              learningCandidates: repos.learningCandidates,
              policyRules: repos.policyRules,
              approvalRequests: repos.approvalRequests,
              decisionResponses: repos.decisionResponses,
              executionGrants: repos.executionGrants,
              orchestration: repos.events ? { events: repos.events, hypotheses: repos.hypotheses, ...(await executionOptionsFor(workspace.id)) } : undefined,
              truthSources: truthSourcesFor?.(workspace.id),
              scheduler: scheduler ? { admissions: scheduler.admissions, userId: workspace.ownerUserId, limits: scheduler.limits, leaseMs: scheduler.leaseMs } : undefined,
            },
            workspace.id,
          );
          if (result.needsProcessed.length > 0) {
            console.log(`[portfolio-cycle-loop] workspace ${workspace.id}: processed ${result.needsProcessed.length} real Need(s)`);
          }
        } catch (error) {
          console.error(`[portfolio-cycle-loop] workspace ${workspace.id} failed`, error);
        }
      }
    } finally {
      running = false;
    }
  }, intervalMs);

  return { stop: () => clearInterval(timer) };
}
