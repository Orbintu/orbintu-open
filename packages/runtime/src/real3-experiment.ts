import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import nodePath from "node:path";
import { promisify } from "node:util";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { deriveFromExplicitCorrection, submitCapabilityBeliefCandidate, toCapabilityBeliefDraft } from "@orbintu/orbi-core";
import { handlePersonalRuntimeEvent } from "./handle.js";
import { runPortfolioCycle, type NeedCycleOutcome } from "./portfolio-cycle.js";
import { materializeAuthorizedResources } from "./real-resources.js";
import type { ExecutionEnvironmentProvider } from "./execution-provider.js";
import { authorizedPathsOf, type DiffSummary, type SandboxConfig, type SandboxEnvironment } from "./sandbox.js";
import { observerEnv, type AvailableSources, type RegisteredCommand, type TruthRegistryEntry } from "./truth.js";

const execFileAsync = promisify(execFile);

/**
 * REAL-3 — the controlled sandbox-execution experiment.
 *
 * Semantics are a SCRIPTED fixture R (so REALITY_LEVEL stays R0). The
 * repository, the disposable environment, the file mutation and the
 * independent verification are real: the source is the actual ORBINTU
 * checkout at an exact committed revision; the change happens ONLY inside the
 * environment; the primary checkout is measured before and after.
 */
export const REAL3_FIXTURE_PATH = "docs/reality/fixtures/real3-target.txt";
export const REAL3_REQUIRED_CONTENT = "REAL3_MARKER=SANDBOX_PROOF_OK\n";
export const REAL3_SIGNAL = "Update the REAL-3 sandbox proof marker to the required value and prove the isolated repository contains the requested state, for the ORBINTU repository project.";
export const REAL3_REQUIREMENT = "The sandbox proof marker holds the required value";
const sha256 = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

export interface Real3Sources { available: AvailableSources; entries: TruthRegistryEntry[] }

/** The registered EXECUTE capability (one exact, bounded file edit) and the SANDBOX-surface observation that verifies it. */
export function real3Sources(sourceRoot: string, overrides: Partial<RegisteredCommand> = {}): Real3Sources {
  const setMarker: RegisteredCommand = {
    file: "orbintu:file-edit", args: [], effectClass: "EXECUTE", fileEdit: { path: REAL3_FIXTURE_PATH, content: REAL3_REQUIRED_CONTENT },
    allowedPaths: [REAL3_FIXTURE_PATH], maxWrites: 1, maxWriteBytes: 256, timeoutMs: 30_000, idempotent: true, ...overrides,
  };
  return {
    available: { repository: { root: sourceRoot }, file: { root: sourceRoot }, buildTest: { root: sourceRoot, commands: { "set-real3-marker": setMarker } } },
    entries: [
      { id: "marker-update", kind: "BUILD", scope: "set-real3-marker", matches: ["apply the registered marker update"] },
      { id: "marker-state", kind: "FILE_STATE", scope: REAL3_FIXTURE_PATH, surface: "SANDBOX", matches: ["sandbox proof marker"], expect: { sha256: sha256(REAL3_REQUIRED_CONTENT) }, maxFreshnessMs: 60 * 60 * 1000 },
    ],
  };
}

/** A scripted R: classifies the Signal as a Need, proposes one Requirement, and for that Requirement proposes the typed Demand (do it / verify it). */
export function createControlledSandboxProvider(): ReasoningProvider & { calls: number } {
  const provider = {
    name: "fixture-controlled-r", calls: 0,
    async reason(req: { prompt: string }) {
      provider.calls += 1;
      if (req.prompt.includes("SIGNAL_RESOLUTION_PROPOSAL")) return { content: JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "controlled", confidence: 0.95, alternativeCategories: [] }) };
      const target = /^- Requirement \([A-Z_]+\): (.+)$/m.exec(req.prompt)?.[1];
      const body = target
        ? { kind: "UNDERSTANDING", summary: "controlled: change the sandbox, then verify it independently", requirementProposals: [], demandProposals: [
            { kind: "DEMAND_PROPOSAL", demandType: "EXECUTION", description: "Apply the registered marker update inside the isolated repository" },
            { kind: "DEMAND_PROPOSAL", demandType: "VERIFICATION", description: "Verify the sandbox proof marker holds the required value" },
          ] }
        : { kind: "UNDERSTANDING", summary: "controlled: one bounded, verifiable change", requirementProposals: [{ kind: "REQUIREMENT_PROPOSAL", description: REAL3_REQUIREMENT }], demandProposals: [] };
      return { content: JSON.stringify(body) };
    },
  };
  return provider;
}

async function gitOut(root: string, ...args: string[]): Promise<string> {
  return (await execFileAsync("git", args, { cwd: root, timeout: 30_000, maxBuffer: 10_000_000, env: observerEnv() })).stdout;
}

export interface HostState { head: string; statusPorcelain: string; targetSha256: string | null }
export async function captureHostState(root: string): Promise<HostState> {
  let target: string | null = null;
  try { target = sha256(await readFile(nodePath.join(root, REAL3_FIXTURE_PATH))); } catch { target = null; }
  return { head: (await gitOut(root, "rev-parse", "HEAD")).trim(), statusPorcelain: await gitOut(root, "status", "--porcelain"), targetSha256: target };
}

export async function delegateCapability(repos: Repositories, workspaceId: string, capability: string): Promise<void> {
  const ref = `00000000-0000-4000-8000-${String(Date.now() % 1e12).padStart(12, "0")}`;
  const draft = toCapabilityBeliefDraft(deriveFromExplicitCorrection({ workspaceId, targetType: "CAPABILITY_BELIEF", proposedChange: "x", scope: { level: "USER" }, correctionRef: ref }), { capability, scope: { level: "USER" }, wantsToDelegate: true, executes: true });
  await submitCapabilityBeliefCandidate({ learningCandidates: repos.learningCandidates }, draft);
}

export interface Real3ExperimentInput {
  workspaceId: string;
  userId: string;
  /** The primary checkout: the authorized SOURCE resource. Read-only to the experiment. */
  sourceRoot: string;
  sandbox: SandboxConfig;
  /** REAL-4S: run the experiment in this provider (default: the local development provider). */
  provider?: ExecutionEnvironmentProvider;
  sources?: Real3Sources;
  baseRevision?: string;
  maxTicks?: number;
  cleanupOnVerified?: boolean;
  /** Test hook: replaces how the (already authorized) capability runs. */
  runCommand?: import("./ntu-execution.js").CommandRunner;
}

export interface Real3ExperimentResult {
  needId: string | undefined;
  projectId: string;
  requirementIds: string[];
  requirementStatuses: string[];
  outcomes: NeedCycleOutcome[][];
  counts: { workNodes: number; taskCapsules: number; ntuRuns: number; runStatuses: string[]; eventTypes: string[] };
  environment?: SandboxEnvironment;
  diff?: DiffSummary;
  authorizedPaths: readonly string[];
  evidence: Array<{ id: string; type: string; provenanceSource: string; sourceRef: string | null; proposition: string }>;
  host: { before: HostState; after: HostState; unchanged: boolean };
}

export async function runReal3Experiment(repos: Repositories, input: Real3ExperimentInput): Promise<Real3ExperimentResult> {
  const sources = input.sources ?? real3Sources(input.sourceRoot);
  const before = await captureHostState(input.sourceRoot);
  const project = await repos.projects.create({ workspaceId: input.workspaceId, title: "ORBINTU repository" } as never);
  await materializeAuthorizedResources({ resources: repos.resources }, input.workspaceId, project.id, { repository: sources.available.repository, file: sources.available.file });
  await delegateCapability(repos, input.workspaceId, "Registered marker update");
  const provider = createControlledSandboxProvider();
  const handled = await handlePersonalRuntimeEvent(
    { events: repos.events, needs: repos.needs, reasoningProvider: provider, projectSource: repos.projects, decisionSink: repos.decisionQueue },
    { workspaceId: input.workspaceId, userId: input.userId, type: "USER_MESSAGE", source: "real3", idempotencyKey: `real3-${Date.now()}-${Math.random()}`, rawSignalText: REAL3_SIGNAL },
  );
  const outcomes: NeedCycleOutcome[][] = [];
  const needId = handled.needId;
  const sandbox = { config: input.sandbox, ...(input.provider ? { provider: input.provider } : {}), cleanupOnVerified: input.cleanupOnVerified ?? false };
  for (let tick = 0; tick < (input.maxTicks ?? 6); tick += 1) {
    const res = await runPortfolioCycle({
      needs: repos.needs, goals: repos.goals, projects: repos.projects, decisionQueue: repos.decisionQueue, requirements: repos.requirements, evidence: repos.evidence, work: repos.work, taskCapsules: repos.taskCapsules,
      ntuRuns: repos.ntuRuns, openLoops: repos.openLoops, skills: repos.skills, resources: repos.resources, capabilities: repos.capabilities, responsibilities: repos.responsibilities, waitConditions: repos.waitConditions,
      policyRules: repos.policyRules, learningCandidates: repos.learningCandidates, reasoningProvider: provider,
      orchestration: { events: repos.events, hypotheses: repos.hypotheses, executeWork: true, sandbox, ...(input.runCommand ? { commandRunner: input.runCommand } : {}) },
      truthSources: { available: sources.available, entries: sources.entries },
    }, input.workspaceId);
    outcomes.push([...res.needsProcessed]);
    const reqs = needId ? await repos.requirements.listByNeed(needId) : [];
    if (reqs.length > 0 && reqs.every((r) => r.status === "VERIFIED")) break;
  }
  const requirements = needId ? await repos.requirements.listByNeed(needId) : [];
  const capsules = needId ? await repos.taskCapsules.listByNeed(needId) : [];
  let workNodes = 0; const runs = []; const eventTypes: string[] = []; const evidence: Real3ExperimentResult["evidence"] = [];
  for (const r of requirements) {
    workNodes += (await repos.work.listWorkNodesByRequirement(r.id)).length;
    for (const e of await repos.evidence.listBySubject("REQUIREMENT", r.id)) evidence.push({ id: e.id, type: e.type, provenanceSource: e.provenanceSource, sourceRef: e.provenanceSourceRef, proposition: e.proposition });
  }
  for (const c of capsules) for (const run of await repos.ntuRuns.listByTaskCapsule(c.id)) { runs.push(run); for (const ev of await repos.ntuRuns.listEvents(run.id)) eventTypes.push(ev.type); }
  let environment: SandboxEnvironment | undefined; let diff: DiffSummary | undefined; let authorizedPaths: readonly string[] = [];
  if (capsules[0]) {
    try { const prov = input.provider ?? (await import("./execution-provider.js")).createLocalDevProvider(input.sandbox); environment = await prov.resolve(capsules[0].id); diff = await prov.diff(environment); } catch { /* cleaned up or never created */ }
    authorizedPaths = authorizedPathsOf(sources.available.buildTest!.commands["set-real3-marker"]!);
  }
  const after = await captureHostState(input.sourceRoot);
  return {
    needId, projectId: project.id, requirementIds: requirements.map((r) => r.id), requirementStatuses: requirements.map((r) => r.status), outcomes,
    counts: { workNodes, taskCapsules: capsules.length, ntuRuns: runs.length, runStatuses: runs.map((r) => r.status), eventTypes }, environment, diff, authorizedPaths, evidence,
    host: { before, after, unchanged: before.head === after.head && before.statusPorcelain === after.statusPorcelain && before.targetSha256 === after.targetSha256 },
  };
}
