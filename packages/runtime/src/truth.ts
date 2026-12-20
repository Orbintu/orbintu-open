import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import nodePath from "node:path";
import { promisify } from "node:util";
import type { EvidenceRepository, EvidenceRow, RequirementRepository, RequirementRow } from "@orbintu/db";
import { retrieveFile, transitionRequirement, verifyRequirement, type InformationGatherQuery, type InformationGatherResult, type InformationProvider } from "@orbintu/orbi-core";

const execFileAsync = promisify(execFile);

/**
 * INTEL-3 — Real I / Truth Intelligence (runtime layer). A small, typed
 * chain over ORBINTU's existing Evidence architecture (no second one):
 *   InformationDemand -> SourcePlan -> bounded Observation adapter ->
 *   idempotent Evidence ingestion -> truth assessment -> Requirement
 *   consequence.
 * Invariants: MODEL OUTPUT != OBSERVATION (nothing here calls a model),
 * INFERRED != VERIFIED (only `verifyRequirement` can VERIFY), a claim is
 * never reality (USER_DECLARED stays USER_DECLARED and never verifies).
 */

export const INFORMATION_DEMAND_KINDS = ["REPO_STATE", "BUILD", "TEST", "FILE_CONTENT", "FILE_STATE", "DESIGN_INTENT", "PRODUCTION_BEHAVIOR", "USER_KNOWLEDGE", "UNSUPPORTED"] as const;
export type InformationDemandKind = (typeof INFORMATION_DEMAND_KINDS)[number];

/** A typed, unresolved question about a Requirement. `kind` is always caller-declared — it is never guessed from free text. */
export interface InformationDemand {
  requirementId: string;
  question: string;
  kind: InformationDemandKind;
  /** The proposition concerns the state of the world *now*; historical evidence cannot satisfy it. */
  requiresCurrentState: boolean;
  /** Path for FILE_CONTENT/DESIGN_INTENT, the registered command key for BUILD/TEST. */
  scope?: string;
  maxFreshnessMs?: number;
  /** Registry entry the demand was derived from (absent for UNSUPPORTED). */
  derivedFromEntry?: string;
  /** FILE_STATE only: the typed proposition about the file. Default `{ exists: true }`. */
  expect?: FileStateExpectation;
  /** REAL-3: where the proposition is observed. `SANDBOX` = inside the NTU execution environment (exists only once one is provisioned); default `SOURCE` = the authorized source. */
  surface?: "SOURCE" | "SANDBOX";
}

/** REAL-2: a bounded, typed file proposition. `jsonPath` ("scripts.build") asks whether a JSON manifest declares that key — the file's *facts*, never its contents. */
export interface FileStateExpectation { exists?: boolean; jsonPath?: string; /** REAL-3: the file's exact content digest. Lets a verifier prove "this file holds the required value" without ever storing the content. */ sha256?: string }

/** A registered, bounded command. Used both to OBSERVE (INTEL-3) and, as an execution capability, to run (INTEL-8). Nothing outside this definition is ever executed. */
export interface RegisteredCommand {
  file: string;
  args: readonly string[];
  /** Declared safe to re-run after an interrupted attempt. Default false: an interrupted, non-idempotent command is never auto-retried. */
  idempotent?: boolean;
  timeoutMs?: number;
  /** Assumptions the Task's scope depends on; if any is false the executor returns TASK_SCOPE_WRONG instead of running. */
  requires?: { fileExists?: readonly string[] };
  /** REAL-2: what running this command does. `OBSERVE` = safe to run to observe reality (I); `EXECUTE` = an execution capability (NTU) that must never be used as an observer. Undefined keeps the pre-REAL-2 behavior (usable for both). */
  effectClass?: "OBSERVE" | "EXECUTE";
  /** REAL-2: which observation this command is registered to make. */
  observerClass?: "TYPECHECK" | "BUILD" | "TEST";
  /** REAL-2: cap on captured output; exceeding it is an observation failure, never a partial observation. */
  maxOutputBytes?: number;
  /**
   * REAL-3: a bounded, registered FILE MUTATION capability (an EXECUTE entry). The operator fixes the exact path and content; nothing
   * about the write comes from a model. It runs in-process inside the execution environment (no child process) and is refused outside it.
   */
  fileEdit?: { path: string; content: string };
  /** REAL-3: the exact set of environment-relative paths this capability may change (a trailing "/" allows a directory prefix). Anything else in the diff is TASK_SCOPE_WRONG. Defaults to `fileEdit.path`. */
  allowedPaths?: readonly string[];
  /** REAL-3: budgets on the observed diff. */
  maxWrites?: number;
  maxWriteBytes?: number;
  /** REAL-4S: resource limits for the workload. Enforced as far as the provider can (kernel CPU-time; the rest as its report states). */
  limits?: { cpuSeconds?: number; memoryBytes?: number; maxProcesses?: number };
}

export type SourceKind = "REPOSITORY" | "BUILD_TEST" | "FILE";

export interface AvailableSources {
  /** REAL-3: the execution-environment observation surface. Present = an environment provider is configured; `root` is set only once an environment exists (never invented). */
  sandboxFile?: { root?: string };
  repository?: { root: string };
  buildTest?: { root: string; commands: Readonly<Record<string, RegisteredCommand>>; timeoutMs?: number };
  file?: { root: string };
}

export type SourcePlan =
  | { kind: "SELECTED_SOURCE"; source: SourceKind; reason: string }
  /** Existing Evidence already satisfies the demand's freshness; observing again would be waste. */
  | { kind: "EXISTING_EVIDENCE_SUFFICIENT"; reason: string; evidenceIds: readonly string[] }
  | { kind: "NO_AVAILABLE_SOURCE"; reason: string }
  | { kind: "USER_INFORMATION_REQUIRED"; reason: string };

/** Chooses only among sources that are actually configured; never invents one. */
export function planSource(demand: InformationDemand, available: AvailableSources, existing: readonly EvidenceRow[] = [], now: Date = new Date()): SourcePlan {
  if (demand.kind !== "USER_KNOWLEDGE" && demand.kind !== "UNSUPPORTED") {
    const assessment = assessTruth(demand, existing, now);
    if (assessment.state === "OBSERVED_SUPPORTS") {
      return { kind: "EXISTING_EVIDENCE_SUFFICIENT", reason: demand.requiresCurrentState ? "a fresh-enough observation already exists" : "a historical observation suffices for this non-current proposition", evidenceIds: assessment.evidenceIds };
    }
  }
  switch (demand.kind) {
    case "UNSUPPORTED":
      return { kind: "NO_AVAILABLE_SOURCE", reason: "no registered source binding matches this Requirement; nothing is invented" };
    case "USER_KNOWLEDGE":
      return { kind: "USER_INFORMATION_REQUIRED", reason: "Only the user can supply this; no observable source can establish it." };
    case "REPO_STATE":
      return available.repository ? { kind: "SELECTED_SOURCE", source: "REPOSITORY", reason: "repository state is observable via git" } : { kind: "NO_AVAILABLE_SOURCE", reason: "no repository source configured" };
    case "BUILD":
    case "TEST": {
      const command = demand.scope ? available.buildTest?.commands[demand.scope] : undefined;
      if (command?.effectClass === "EXECUTE") return { kind: "NO_AVAILABLE_SOURCE", reason: `command "${demand.scope}" is registered as an execution capability, not an observer` };
      return command
        ? { kind: "SELECTED_SOURCE", source: "BUILD_TEST", reason: `registered command "${demand.scope}" observes this` }
        : { kind: "NO_AVAILABLE_SOURCE", reason: `no registered build/test command for scope "${demand.scope ?? "(none)"}"` };
    }
    case "FILE_CONTENT":
    case "FILE_STATE":
    case "DESIGN_INTENT":
      if (demand.surface === "SANDBOX") return demand.scope && available.sandboxFile ? { kind: "SELECTED_SOURCE", source: "FILE", reason: "the file is observable inside the execution environment" } : { kind: "NO_AVAILABLE_SOURCE", reason: "no execution environment observation surface" };
      return demand.scope && available.file ? { kind: "SELECTED_SOURCE", source: "FILE", reason: "the file is readable inside the authorized root" } : { kind: "NO_AVAILABLE_SOURCE", reason: "no file source or path" };
    case "PRODUCTION_BEHAVIOR":
      // I-09: documents/files/repository state cannot establish runtime production behavior.
      return { kind: "NO_AVAILABLE_SOURCE", reason: "production behavior is not observable from repository files, docs, or build output; a runtime observation source is required" };
  }
}

export interface Observation {
  proposition: string;
  content: string;
  source: "FILE" | "SYSTEM";
  sourceRef: string;
  observedAt: string;
  /** Structured, machine-checkable outcome for conflict/support decisions. */
  outcome?: { scope: string; exitCode: number };
}

export type ObservationFailureKind = "TIMEOUT" | "OUTPUT_LIMIT" | "SPAWN_FAILED" | "MALFORMED_RESULT" | "NOT_A_REPOSITORY" | "SENSITIVE_PATH" | "PATH_OUTSIDE_ROOT" | "SOURCE_UNAVAILABLE";

/** REAL-2: the observer could not establish anything. This is NOT an observation (a failing build IS one) and must never become Evidence; it is recorded only as a failed invocation. */
export class ObservationFailure extends Error {
  constructor(public readonly failureKind: ObservationFailureKind, message: string) {
    super(message);
    this.name = "ObservationFailure";
  }
}

/** Only these variables reach an observer process. Credentials and tokens in the ambient environment never do. */
const OBSERVER_ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM", "CI", "NODE_ENV", "PNPM_HOME", "COREPACK_HOME"] as const;
export function observerEnv(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of OBSERVER_ENV_ALLOWLIST) { const v = source[key]; if (typeof v === "string") env[key] = v; }
  return env;
}

const SENSITIVE_SEGMENT = /^(\.env(\..*)?|\.npmrc|\.netrc|\.pgpass|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|keystore)|credentials(\.json)?|secrets?(\..*)?)$/i;
const SENSITIVE_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kube", ".docker", ".config/gcloud"]);
/** True when a root-relative path names a well-known credential/secret location. Such paths are never observed, not even for existence. */
export function isSensitivePath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]+/).filter((p) => p.length > 0 && p !== ".");
  return parts.some((p, i) => SENSITIVE_DIRS.has(p) || SENSITIVE_DIRS.has(parts.slice(i, i + 2).join("/")) || SENSITIVE_SEGMENT.test(p));
}

/** Resolves a root-relative path and proves — through symlinks — that it stays inside the authorized root and is not a credential location. */
export function resolveObservablePath(root: string, relativePath: string): string {
  if (isSensitivePath(relativePath)) throw new ObservationFailure("SENSITIVE_PATH", `"${relativePath}" is a credential/secret location and is never observed`);
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { throw new ObservationFailure("SOURCE_UNAVAILABLE", "authorized root is not accessible"); }
  const target = nodePath.resolve(realRoot, relativePath);
  if (target !== realRoot && !target.startsWith(realRoot + nodePath.sep)) throw new ObservationFailure("PATH_OUTSIDE_ROOT", `"${relativePath}" resolves outside the authorized root`);
  // Follow symlinks for the deepest existing ancestor: a link inside the root that points outside it is outside the root.
  let probe = target;
  for (;;) {
    try { const real = realpathSync(probe); if (real !== realRoot && !real.startsWith(realRoot + nodePath.sep)) throw new ObservationFailure("PATH_OUTSIDE_ROOT", `"${relativePath}" resolves outside the authorized root through a symbolic link`); break; }
    catch (error) {
      if (error instanceof ObservationFailure) throw error;
      const parent = nodePath.dirname(probe);
      if (parent === probe || probe === realRoot) break;
      probe = parent;
    }
  }
  return target;
}

export async function observeRepository(root: string, now: Date = new Date()): Promise<Observation> {
  // Fixed git subcommands only, exact cwd, allowlisted env, timeout + output cap. Nothing here can write, fetch, commit or push.
  const git = async (...args: string[]) => (await execFileAsync("git", args, { cwd: root, timeout: 10_000, maxBuffer: 1_000_000, env: observerEnv() })).stdout.trim();
  let top: string;
  try { top = await git("rev-parse", "--show-toplevel"); } catch { throw new ObservationFailure("NOT_A_REPOSITORY", "the authorized root is not a git repository"); }
  // A root that merely lives inside some other repository must not observe that parent repository.
  let realTop: string; let realRoot: string;
  try { realTop = realpathSync(top); realRoot = realpathSync(root); } catch { throw new ObservationFailure("SOURCE_UNAVAILABLE", "authorized root is not accessible"); }
  if (realTop !== realRoot) throw new ObservationFailure("NOT_A_REPOSITORY", "the authorized root is not the root of its git repository");
  const [head, branch, status] = await Promise.all([git("rev-parse", "HEAD"), git("rev-parse", "--abbrev-ref", "HEAD"), git("status", "--porcelain")]);
  const clean = status.length === 0;
  return {
    proposition: `Repository HEAD is ${head} on ${branch}; working tree is ${clean ? "clean" : "dirty"}`,
    content: JSON.stringify({ head, branch, clean }),
    source: "SYSTEM", sourceRef: `git:${head}:${clean ? "clean" : "dirty"}`, observedAt: now.toISOString(),
  };
}

/** Runs only a registered command (never caller-supplied shell text), with a timeout, output cap and allowlisted environment, recording command/exit/scope/observed_at. A non-zero exit is a real observation; a timeout, output overflow or spawn failure is an ObservationFailure (no Evidence). */
export async function observeBuildTest(config: NonNullable<AvailableSources["buildTest"]>, scope: string, now: () => Date = () => new Date()): Promise<Observation> {
  const command = config.commands[scope];
  if (!command) throw new RangeError(`No registered build/test command for scope "${scope}".`);
  if (command.effectClass === "EXECUTE") throw new ObservationFailure("SOURCE_UNAVAILABLE", `command "${scope}" is an execution capability, not an observer`);
  let exitCode = 0;
  try {
    await execFileAsync(command.file, [...command.args], { cwd: config.root, timeout: config.timeoutMs ?? 120_000, maxBuffer: command.maxOutputBytes ?? 10_000_000, env: observerEnv() });
  } catch (error) {
    const e = error as { code?: unknown; killed?: boolean; signal?: string | null };
    if (e.killed === true || e.signal === "SIGTERM") throw new ObservationFailure("TIMEOUT", `command "${scope}" timed out; no outcome was observed`);
    if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new ObservationFailure("OUTPUT_LIMIT", `command "${scope}" exceeded its output limit; no outcome was observed`);
    if (typeof e.code !== "number") throw new ObservationFailure("SPAWN_FAILED", `command "${scope}" could not be run (${String(e.code ?? "unknown")})`);
    exitCode = e.code;
  }
  const observedAt = now().toISOString();
  return {
    proposition: `Command "${scope}" (${command.file} ${command.args.join(" ")}) ${exitCode === 0 ? "exited 0 (passed)" : `exited ${exitCode} (failed)`}`,
    content: JSON.stringify({ scope, command: [command.file, ...command.args], exitCode, observedAt, ...(command.observerClass ? { observerClass: command.observerClass } : {}) }),
    source: "SYSTEM", sourceRef: `cmd:${scope}`, observedAt, outcome: { scope, exitCode },
  };
}

/** File observation: existence and content are recorded as facts about the file only; whether they establish the *proposition* is the demand's concern (see DESIGN_INTENT vs PRODUCTION_BEHAVIOR). */
export async function observeFile(root: string, path: string, now: Date = new Date()): Promise<Observation> {
  resolveObservablePath(root, path);
  const result = await retrieveFile(root, path);
  return {
    proposition: result.exists ? `File ${path} exists and contains the recorded text` : `File ${path} does not exist`,
    content: result.exists ? (result.content ?? "") : "",
    source: "FILE", sourceRef: path, observedAt: now.toISOString(),
  };
}

function jsonPathPresent(value: unknown, jsonPath: string): boolean {
  let cursor: unknown = value;
  for (const key of jsonPath.split(".")) {
    if (typeof cursor !== "object" || cursor === null || !Object.prototype.hasOwnProperty.call(cursor, key)) return false;
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return true;
}

/**
 * REAL-2: a bounded file *proposition*, not a file read. Records existence,
 * a content digest and size — never the content — and (for a JSON manifest)
 * whether a declared key is present. `holds` says whether the observed fact
 * matches the demanded expectation; the same structured outcome the
 * conflict/support logic already uses for commands.
 */
export async function observeFileState(root: string, relativePath: string, expect: FileStateExpectation = { exists: true }, now: Date = new Date()): Promise<Observation> {
  const target = resolveObservablePath(root, relativePath);
  const wantExists = expect.exists !== false;
  let exists = false; let sha256: string | undefined; let bytes: number | undefined; let keyPresent: boolean | undefined;
  try {
    const stats = await stat(target);
    if (stats.isFile()) {
      exists = true; bytes = stats.size;
      const buffer = await readFile(target);
      sha256 = createHash("sha256").update(buffer).digest("hex");
      if (expect.jsonPath !== undefined) {
        try { keyPresent = jsonPathPresent(JSON.parse(buffer.toString("utf-8")), expect.jsonPath); }
        catch { throw new ObservationFailure("MALFORMED_RESULT", `"${relativePath}" is not valid JSON, so "${expect.jsonPath}" cannot be established`); }
      }
    }
  } catch (error) {
    if (error instanceof ObservationFailure) throw error;
    if (!(typeof error === "object" && error !== null && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) throw new ObservationFailure("SOURCE_UNAVAILABLE", `"${relativePath}" could not be inspected`);
  }
  const holds = expect.sha256 !== undefined ? exists && sha256 === expect.sha256 : expect.jsonPath !== undefined ? exists && keyPresent === true : exists === wantExists;
  const what = expect.sha256 !== undefined ? `File ${relativePath} ${exists ? (sha256 === expect.sha256 ? "holds the required content" : "does not hold the required content") : "does not exist"}` : expect.jsonPath !== undefined ? `File ${relativePath} ${exists ? (keyPresent ? `declares "${expect.jsonPath}"` : `does not declare "${expect.jsonPath}"`) : "does not exist"}` : `File ${relativePath} ${exists ? "exists" : "does not exist"}`;
  return {
    proposition: `${what}${sha256 ? ` (sha256 ${sha256.slice(0, 12)}, ${bytes} bytes)` : ""}`,
    content: JSON.stringify({ scope: relativePath, path: relativePath, exists, ...(sha256 ? { sha256, bytes } : {}), ...(keyPresent !== undefined ? { jsonPath: expect.jsonPath, keyPresent } : {}), expect: { exists: wantExists, ...(expect.jsonPath !== undefined ? { jsonPath: expect.jsonPath } : {}), ...(expect.sha256 !== undefined ? { sha256: expect.sha256 } : {}) }, holds }),
    // SYSTEM, not FILE: this is the runtime directly observing the file's STATE (existence/digest/declared key) — exactly the proposition demanded. FILE_CONTENT (reading a document's text) stays FILE and cannot verify on its own.
    source: "SYSTEM", sourceRef: `file-state:${relativePath}`, observedAt: now.toISOString(),
  };
}

export async function observe(demand: InformationDemand, plan: Extract<SourcePlan, { kind: "SELECTED_SOURCE" }>, available: AvailableSources, now: () => Date = () => new Date()): Promise<Observation> {
  if (plan.source === "REPOSITORY") return observeRepository(available.repository!.root, now());
  if (plan.source === "BUILD_TEST") return observeBuildTest(available.buildTest!, demand.scope!, now);
  if (demand.kind === "FILE_STATE") {
    if (demand.surface === "SANDBOX") {
      const sandboxRoot = available.sandboxFile?.root;
      if (!sandboxRoot) throw new ObservationFailure("SOURCE_UNAVAILABLE", "no execution environment exists to observe");
      return observeFileState(sandboxRoot, demand.scope!, demand.expect, now());
    }
    return observeFileState(available.file!.root, demand.scope!, demand.expect, now());
  }
  return observeFile(available.file!.root, demand.scope!, now());
}

export interface IngestDeps {
  evidence: Pick<EvidenceRepository, "create" | "listBySubject"> & Partial<Pick<EvidenceRepository, "createIdempotent">>;
}

function observationKey(obs: Observation): string {
  return createHash("sha256").update(`${obs.sourceRef}\n${obs.observedAt}\n${obs.proposition}`).digest("hex").slice(0, 16);
}

/**
 * Idempotent ingestion. Logical identity = (Requirement, source ref,
 * observed_at, proposition): the same observation converges on one row
 * even under concurrent writers (DB partial unique index, INTEL-3C); a
 * genuinely different observation (different observed_at/outcome) stays
 * distinct. Falls back to check-then-create (sequential-only) when the
 * repository lacks `createIdempotent`.
 */
export async function ingestObservation(deps: IngestDeps, workspaceId: string, requirementId: string, obs: Observation): Promise<{ row: EvidenceRow; created: boolean }> {
  const key = observationKey(obs);
  const input = {
    workspaceId, type: "DIRECTLY_OBSERVED" as const, proposition: obs.proposition, content: obs.content,
    provenance: { source: obs.source, sourceRef: `${obs.sourceRef}#${key}`, capturedAt: new Date().toISOString() },
    observedAt: obs.observedAt,
    links: [{ subjectType: "REQUIREMENT" as const, subjectId: requirementId }],
  };
  if (deps.evidence.createIdempotent) {
    const { evidence: row, created } = await deps.evidence.createIdempotent({ ...input, idempotencyKey: `obs:${requirementId}:${key}` });
    return { row, created };
  }
  const existing = await deps.evidence.listBySubject("REQUIREMENT", requirementId);
  const duplicate = existing.find((row) => row.provenanceSourceRef === input.provenance.sourceRef);
  if (duplicate) return { row: duplicate, created: false };
  return { row: await deps.evidence.create(input), created: true };
}

/** A user declaration is recorded as USER_DECLARED and stays that way. */
export async function ingestUserDeclaration(deps: IngestDeps, workspaceId: string, requirementId: string, userId: string, statement: string, now: Date = new Date()): Promise<EvidenceRow> {
  return deps.evidence.create({
    workspaceId, type: "USER_DECLARED", proposition: statement, content: statement,
    provenance: { source: "USER", actorId: userId, capturedAt: now.toISOString() }, observedAt: now.toISOString(),
    links: [{ subjectType: "REQUIREMENT", subjectId: requirementId }],
  });
}

export type TruthState = "UNKNOWN" | "USER_DECLARED" | "OBSERVED_SUPPORTS" | "OBSERVED_CONTRADICTS" | "STALE" | "CONFLICTED";
export interface TruthAssessment { state: TruthState; evidenceIds: readonly string[]; reason: string }

const DEFAULT_MAX_FRESHNESS_MS = 24 * 60 * 60 * 1000;

/** True for a direct observation whose structured outcome is a failure — grounded contradiction, not a claim. */
export function isContradictingObservation(row: EvidenceRow): boolean {
  const code = exitCodeOf(row);
  return row.type === "CONFLICTED" || (row.type === "DIRECTLY_OBSERVED" && code !== undefined && code !== 0);
}

/** The structured outcome of an observation: a command's exit code, or 0/1 for a typed file proposition that holds/does not hold. Never derived from text. */
function exitCodeOf(row: EvidenceRow): number | undefined {
  try {
    const parsed = JSON.parse(row.content) as { exitCode?: unknown; holds?: unknown };
    if (typeof parsed.exitCode === "number") return parsed.exitCode;
    if (typeof parsed.holds === "boolean") return parsed.holds ? 0 : 1;
    return undefined;
  } catch { return undefined; }
}

/**
 * Freshness-aware. For a `requiresCurrentState` demand, evidence older
 * than the window can never support it (I-08); conflicts are detected
 * from structured outcomes (same scope, differing exit codes), never
 * from text matching.
 */
export function assessTruth(demand: InformationDemand, rows: readonly EvidenceRow[], now: Date = new Date()): TruthAssessment {
  const maxAge = demand.maxFreshnessMs ?? DEFAULT_MAX_FRESHNESS_MS;
  const observed = rows.filter((r) => r.type === "DIRECTLY_OBSERVED");
  const declared = rows.filter((r) => r.type === "USER_DECLARED");
  const isFresh = (r: EvidenceRow) => !demand.requiresCurrentState || now.getTime() - r.observedAt.getTime() <= maxAge;
  const fresh = observed.filter(isFresh);

  if (observed.length > 0 && fresh.length === 0) {
    return { state: "STALE", evidenceIds: observed.map((r) => r.id), reason: "all observations are older than the freshness window for a current-state proposition; revalidation required" };
  }
  const outcomes = fresh.map((r) => ({ r, code: exitCodeOf(r) })).filter((o): o is { r: EvidenceRow; code: number } => o.code !== undefined);
  if (outcomes.some((o) => o.code === 0) && outcomes.some((o) => o.code !== 0)) {
    return { state: "CONFLICTED", evidenceIds: outcomes.map((o) => o.r.id), reason: "fresh observations of the same scope disagree (exit 0 and non-zero); not resolved by picking one" };
  }
  if (fresh.length > 0) {
    if (outcomes.length > 0 && outcomes.every((o) => o.code !== 0)) return { state: "OBSERVED_CONTRADICTS", evidenceIds: outcomes.map((o) => o.r.id), reason: "fresh observation shows failure" };
    return { state: "OBSERVED_SUPPORTS", evidenceIds: fresh.map((r) => r.id), reason: "fresh direct observation" };
  }
  if (declared.length > 0) return { state: "USER_DECLARED", evidenceIds: declared.map((r) => r.id), reason: "only a user claim exists; a claim is not an observation" };
  return { state: "UNKNOWN", evidenceIds: [], reason: "no evidence" };
}

export interface ConsequenceDeps {
  evidence: Pick<EvidenceRepository, "getById">;
  requirements: Pick<RequirementRepository, "getById" | "updateWithVersion">;
}

/**
 * The only place truth changes Requirement state. Support VERIFIES only
 * through `verifyRequirement` (SYSTEM_VALIDATION requires SYSTEM
 * provenance, so a FILE observation alone cannot verify); contradiction
 * and staleness reopen; conflict, user claims, and unknowns change nothing.
 */
export async function applyTruthConsequence(deps: ConsequenceDeps, requirement: RequirementRow, assessment: TruthAssessment): Promise<{ action: "VERIFIED" | "REOPENED" | "NONE"; status: RequirementRow["status"] }> {
  const current = (await deps.requirements.getById(requirement.id)) ?? requirement;
  if (assessment.state === "OBSERVED_SUPPORTS") {
    const result = await verifyRequirement({ evidence: deps.evidence, requirements: deps.requirements }, { requirementId: current.id, method: "SYSTEM_VALIDATION", evidenceRefs: assessment.evidenceIds.slice(0, 1) });
    return result.outcome === "VERIFIED" ? { action: "VERIFIED", status: result.requirementStatus } : { action: "NONE", status: current.status };
  }
  if ((assessment.state === "OBSERVED_CONTRADICTS" || assessment.state === "STALE") && (current.status === "VERIFIED" || current.status === "SATISFIED_UNVERIFIED")) {
    const reopened = await transitionRequirement(deps.requirements, current.id, current.stateVersion, { to: assessment.state === "STALE" ? "PARTIAL" : "UNSATISFIED" });
    return { action: "REOPENED", status: reopened.status };
  }
  return { action: "NONE", status: current.status };
}

/**
 * The seam that lets O drive I: an `InformationProvider` bound to one
 * Requirement's typed demand. When O selects RUN_I, the real I port calls
 * `gather`, which plans a source, observes, and ingests Evidence — so
 * O's next gap assessment sees real new Evidence. Non-selected plans are
 * reported honestly and observe nothing.
 */
export function createPlannedInformationProvider(deps: IngestDeps & { workspaceId: string; demand: InformationDemand; available: AvailableSources }): InformationProvider {
  return {
    name: "PLANNED_SOURCES",
    async gather(_request: InformationGatherQuery): Promise<InformationGatherResult> {
      const existing = await deps.evidence.listBySubject("REQUIREMENT", deps.demand.requirementId);
      const plan = planSource(deps.demand, deps.available, existing);
      if (plan.kind !== "SELECTED_SOURCE") return { content: `${plan.kind}: ${plan.reason}`, raw: plan };
      if (deps.demand.surface === "SANDBOX" && !deps.available.sandboxFile?.root) return { content: "NO_EXECUTION_ENVIRONMENT: nothing to observe until an environment exists", raw: plan };
      const obs = await observe(deps.demand, plan, deps.available);
      const { row, created } = await ingestObservation(deps, deps.workspaceId, deps.demand.requirementId, obs);
      return { content: `${created ? "Ingested" : "Already had"} evidence ${row.id}: ${obs.proposition}`, raw: { plan, evidenceId: row.id, created } };
    },
  };
}

// ---------------------------------------------------------------------
// INTEL-3C — Requirement -> InformationDemand derivation, production registry
// ---------------------------------------------------------------------

/**
 * An explicit, workspace-authorized binding between a class of
 * Requirement and an observable source. Registered by the operator — a
 * Requirement matching one of `matches` (case-insensitive phrase
 * containment) becomes a demand of `kind`. The match is against an
 * operator-declared phrase list, never a guess about the Requirement's
 * meaning; anything unmatched is UNSUPPORTED, not invented.
 */
export interface TruthRegistryEntry {
  id: string;
  kind: Exclude<InformationDemandKind, "UNSUPPORTED">;
  scope?: string;
  matches: readonly string[];
  requiresCurrentState?: boolean;
  maxFreshnessMs?: number;
  /** FILE_STATE only. */
  expect?: FileStateExpectation;
  /** REAL-3: observe inside the execution environment rather than the authorized source. */
  surface?: "SOURCE" | "SANDBOX";
}

export interface WorkspaceTruthConfig {
  available: AvailableSources;
  entries: readonly TruthRegistryEntry[];
}

function stem(token: string): string {
  return token.replace(/(ing|ed|es|s)$/u, "");
}
function significantTokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/u).filter((t) => t.length > 2).map(stem);
}

/**
 * REAL-2: deterministic entry selection shared by Demand derivation (I) and
 * coverage (B), so the two can never disagree about which registered source a
 * Requirement binds to. Still LEXICAL and operator-declared — no meaning is
 * inferred. A phrase matches as a substring (exact) or, failing that, when every
 * significant word of the phrase appears in the text, order-insensitively, after
 * a light plural/tense normalization. The most specific match (longest phrase,
 * exact before token) wins; ties keep registry order.
 */
export function matchTruthEntry<E extends { matches: readonly string[] }>(entries: readonly E[], description: string): E | undefined {
  const text = description.toLowerCase();
  const words = new Set(significantTokens(description));
  let best: { entry: E; score: number } | undefined;
  for (const entry of entries) {
    for (const phrase of entry.matches) {
      const p = phrase.toLowerCase().trim();
      if (p.length === 0) continue;
      let score = 0;
      if (text.includes(p)) score = 10_000 + p.length;
      else {
        const pw = significantTokens(p);
        if (pw.length >= 2 && pw.every((w) => words.has(w))) score = 1_000 + p.length;
      }
      if (score > 0 && (!best || score > best.score)) best = { entry, score };
    }
  }
  return best?.entry;
}

/**
 * REAL-3: OBSERVE != EXECUTE. Picks the registry entry for a piece of text for
 * one PURPOSE. Observing never selects a command registered as EXECUTE, and
 * executing never selects a command registered as OBSERVE (or a non-command
 * source). A command with no declared effectClass keeps its pre-REAL-2
 * behavior (usable for both).
 */
export function selectTruthEntry<E extends TruthRegistryEntry>(purpose: "OBSERVE" | "EXECUTE", entries: readonly E[], available: AvailableSources, text: string): E | undefined {
  const usable = entries.filter((e) => {
    if (e.kind !== "BUILD" && e.kind !== "TEST") return purpose === "OBSERVE";
    const effect = e.scope ? available.buildTest?.commands[e.scope]?.effectClass : undefined;
    return purpose === "OBSERVE" ? effect !== "EXECUTE" : effect !== "OBSERVE";
  });
  return matchTruthEntry(usable, text);
}

const CURRENT_STATE_KINDS = new Set<InformationDemandKind>(["REPO_STATE", "BUILD", "TEST", "FILE_STATE", "PRODUCTION_BEHAVIOR"]);
const HOUR = 60 * 60 * 1000;

/**
 * Derives the typed demand for one unresolved Requirement from real
 * Requirement state: description (against the registry), criticality
 * (tightens freshness), and status. Returns `null` when no information
 * is materially missing (VERIFIED with fresh support, NOT_APPLICABLE).
 */
export function deriveInformationDemand(requirement: RequirementRow, rows: readonly EvidenceRow[], config: WorkspaceTruthConfig, now: Date = new Date()): InformationDemand | null {
  if (requirement.status === "NOT_APPLICABLE") return null;
  const entry = selectTruthEntry("OBSERVE", config.entries, config.available, requirement.description);
  const base = { requirementId: requirement.id, question: `Is it established that: ${requirement.description}` };
  if (!entry) return { ...base, kind: "UNSUPPORTED", requiresCurrentState: true };
  // REAL-3: a proposition about a DISPOSABLE execution environment has nothing to observe until machine Work has run there. Its independent verification belongs to the capsule's verification contract, not to a pre-execution information demand.
  if (entry.surface === "SANDBOX") return null;

  const requiresCurrentState = entry.requiresCurrentState ?? CURRENT_STATE_KINDS.has(entry.kind);
  let maxFreshnessMs = entry.maxFreshnessMs ?? DEFAULT_MAX_FRESHNESS_MS;
  if (requirement.criticality === "CRITICAL") maxFreshnessMs = Math.min(maxFreshnessMs, HOUR);
  else if (requirement.criticality === "HIGH") maxFreshnessMs = Math.min(maxFreshnessMs, 6 * HOUR);
  const demand: InformationDemand = { ...base, kind: entry.kind, requiresCurrentState, scope: entry.scope, maxFreshnessMs, derivedFromEntry: entry.id, ...(entry.expect ? { expect: entry.expect } : {}), ...(entry.surface ? { surface: entry.surface } : {}) };

  if (requirement.status === "VERIFIED" && assessTruth(demand, rows, now).state === "OBSERVED_SUPPORTS") return null;
  return demand;
}

/**
 * The evidence view O's scheduler sees for a Requirement with a demand.
 * The DB rows are untouched; the *view* reclassifies rows using the
 * existing EvidenceType vocabulary so the unmodified `verifyRequirement`
 * (which already refuses CONFLICTED/STALE/UNKNOWN) cannot be driven to
 * VERIFIED by a failing observation, a stale observation for a
 * current-state proposition, an internally conflicting set, or a bare
 * user claim about an observable fact.
 */
export function createTruthEvidenceView(evidence: Pick<EvidenceRepository, "listBySubject" | "getById">, requirementId: string, demand: InformationDemand, now: () => Date = () => new Date()): Pick<EvidenceRepository, "listBySubject" | "getById"> {
  function classify(rows: readonly EvidenceRow[]): EvidenceRow[] {
    const ts = now();
    const conflicted = assessTruth(demand, rows, ts).state === "CONFLICTED";
    const maxAge = demand.maxFreshnessMs ?? DEFAULT_MAX_FRESHNESS_MS;
    return rows.map((row): EvidenceRow => {
      if (row.type === "USER_DECLARED" && demand.kind !== "USER_KNOWLEDGE") return { ...row, type: "UNKNOWN" };
      if (row.type !== "DIRECTLY_OBSERVED") return row;
      if (demand.requiresCurrentState && ts.getTime() - row.observedAt.getTime() > maxAge) return { ...row, type: "STALE" };
      const code = exitCodeOf(row);
      if ((code !== undefined && code !== 0) || conflicted) return { ...row, type: "CONFLICTED" };
      return row;
    });
  }
  return {
    async listBySubject(subjectType, subjectId) {
      const rows = await evidence.listBySubject(subjectType, subjectId);
      if (subjectType !== "REQUIREMENT" || subjectId !== requirementId) return rows;
      // Stale observations are left out of the *list* O reasons over (they stay in the DB and via getById as STALE): a stale row must neither count as backing nor distort method inference (stale + fresh would infer INDEPENDENT_REPEAT_CHECK and wrongly stall a fresh, sufficient observation).
      return classify(rows).filter((row) => row.type !== "STALE");
    },
    async getById(id) {
      const row = await evidence.getById(id);
      if (!row) return row;
      const linked = await evidence.listBySubject("REQUIREMENT", requirementId);
      return linked.some((r) => r.id === id) ? (classify(linked).find((r) => r.id === id) ?? row) : row;
    },
  };
}
