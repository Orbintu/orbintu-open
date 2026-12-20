import type { ExecutionEnvironment } from "@orbintu/domain";
import {
  EXECUTION_SECURITY_MATRIX, SandboxError, applyFileEdit, baselineManifest, captureDiff, cleanupSandbox, createSandbox, listManagedEnvironments, resolveSandbox, runInSandbox,
  type CreateSandboxInput, type DiffSummary, type Manifest, type SandboxCommandResult, type SandboxConfig, type SandboxEnvironment, type SandboxRunOptions, type SecurityGuarantee,
} from "./sandbox.js";
import type { RegisteredCommand } from "./truth.js";

/**
 * REAL-4S — the ExecutionEnvironment PROVIDER seam.
 *
 * NTU, TaskCapsule and ORBI talk to `ExecutionEnvironmentProvider`; none of them
 * knows whether the environment is a development directory, an OS-kernel sandbox,
 * a container or a microVM. Every provider REPORTS what it actually guarantees
 * (`guarantees()`), and product surfaces render that report — never a global
 * constant. Nothing provider-specific belongs in a TaskCapsule.
 */
export type ExecutionProviderId = "local-dev" | "macos-seatbelt" | (string & {});

export interface ProviderGuaranteeReport {
  providerId: ExecutionProviderId;
  /** Plain wording for people. Never provider branding as the product concept. */
  environmentType: string;
  /** True only when a kernel/hypervisor boundary — not ORBINTU's own path checks — enforces the filesystem and network policy. */
  osBoundary: boolean;
  guarantees: Record<string, SecurityGuarantee>;
  /** Pinned identity of what actually ran the workload (OS build, runtime version, policy digest). No floating "latest". */
  identity: Record<string, string>;
  limitations: string[];
  privileged: boolean;
  hostNetworkNamespace: boolean;
  hostPidNamespace: boolean;
}

export interface ExecutionLimits { timeoutMs?: number; maxOutputBytes?: number; cpuSeconds?: number; memoryBytes?: number; maxProcesses?: number }

export interface ExecuteResult extends SandboxCommandResult {
  /** Which limit ended the workload, when one did. */
  limitExceeded?: "CPU_TIME" | "MEMORY" | "PROCESSES";
  peakRssBytes?: number;
  peakProcesses?: number;
}

/** A secret is never part of a command, a capsule, an event or an audit record — only a scoped reference is. */
export interface ScopedSecretRequest { ref: string; envName: string; scope: { needId: string; capsuleId: string; environmentId: string }; expiresAt: string }
export interface SecretResolver { resolve(ref: string): Promise<string | undefined> }
export interface ExecuteOptions extends SandboxRunOptions { limits?: ExecutionLimits; secrets?: ResolvedSecret[] }
export interface ResolvedSecret { ref: string; envName: string; value: string }

const RESERVED_ENV = new Set(["PATH", "HOME", "TMPDIR", "LANG", "ORBINTU_SANDBOX_ID", "OPENSSL_CONF"]);

/**
 * Explicit, scoped injection only. A request must name THIS need/capsule/environment and be unexpired; a reserved variable can never be overridden.
 * Default is ZERO secrets. Values are returned to the caller for one execution and are never stored here.
 */
export async function resolveScopedSecrets(requests: readonly ScopedSecretRequest[], resolver: SecretResolver | undefined, context: { needId: string; capsuleId: string; environmentId: string; now?: Date }): Promise<ResolvedSecret[]> {
  const now = context.now ?? new Date();
  const out: ResolvedSecret[] = [];
  for (const r of requests) {
    if (!resolver) throw new SandboxError("EXECUTION_REFUSED", "a secret was requested but no secret resolver is configured");
    if (r.scope.needId !== context.needId || r.scope.capsuleId !== context.capsuleId || r.scope.environmentId !== context.environmentId) throw new SandboxError("EXECUTION_REFUSED", `secret "${r.ref}" is scoped to a different need, task or environment`);
    if (new Date(r.expiresAt).getTime() <= now.getTime()) throw new SandboxError("EXECUTION_REFUSED", `secret "${r.ref}" has expired`);
    if (RESERVED_ENV.has(r.envName) || !/^[A-Z][A-Z0-9_]{1,63}$/.test(r.envName)) throw new SandboxError("EXECUTION_REFUSED", `"${r.envName}" is not an allowed variable name for a secret`);
    const value = await resolver.resolve(r.ref);
    if (value === undefined) throw new SandboxError("EXECUTION_REFUSED", `secret "${r.ref}" could not be resolved`);
    out.push({ ref: r.ref, envName: r.envName, value });
  }
  return out;
}

export interface ExecutionEnvironmentProvider {
  readonly id: ExecutionProviderId;
  guarantees(): ProviderGuaranteeReport;
  /** Idempotent per capsule: a restart resumes the same environment. */
  create(input: Omit<CreateSandboxInput, "provider">): Promise<SandboxEnvironment>;
  resolve(capsuleId: string): Promise<SandboxEnvironment>;
  execute(env: SandboxEnvironment, command: RegisteredCommand, options?: ExecuteOptions): Promise<ExecuteResult>;
  /** A registered, bounded file mutation, executed inside the provider's boundary. */
  applyFileEdit(env: SandboxEnvironment, command: RegisteredCommand, options?: ExecuteOptions): Promise<ExecuteResult>;
  diff(env: SandboxEnvironment): Promise<DiffSummary>;
  baseline(env: SandboxEnvironment): Promise<Manifest>;
  /** Stops every workload process belonging to the environment. Safe to call when nothing is running. */
  terminate(env: SandboxEnvironment): Promise<void>;
  /** Terminates, then deletes. Refuses anything that is not an environment this installation created. */
  destroy(environmentId: string): Promise<void>;
  /** Environments this installation created (foreign/lookalike directories are excluded). */
  list(): ReturnType<typeof listManagedEnvironments>;
  /** Terminate whatever is still running for an environment id that may no longer be resolvable. */
  terminateById?(environmentId: string): Promise<void>;
}

export function contractProviderInfo(report: ProviderGuaranteeReport): NonNullable<ExecutionEnvironment["provider"]> {
  return { id: report.providerId, osBoundary: report.osBoundary, guarantees: { ...report.guarantees }, identity: { ...report.identity } };
}

// ---------------------------------------------------------------- local development provider

/** The REAL-3 behaviour behind the provider seam. Application-level containment only; never selected in production mode. */
export function createLocalDevProvider(config: SandboxConfig): ExecutionEnvironmentProvider {
  const report: ProviderGuaranteeReport = {
    providerId: "local-dev", environmentType: "An isolated copy of your repository on this machine (contained by ORBINTU's own checks, not by the operating system)", osBoundary: false,
    guarantees: { ...EXECUTION_SECURITY_MATRIX }, identity: { provider: "local-dev", platform: process.platform, node: process.version },
    limitations: [
      "The isolated copy is contained by ORBINTU's own checks, not by the operating system or a container.",
      "A registered command runs as the same user on this machine; ORBINTU controls how it starts and what changed, not everything it could touch.",
      "There is no automatic undo. If work fails part-way, ORBINTU shows what changed and does not pretend it was rolled back.",
      "There is no CPU or memory quota, and network denial is a declared policy, not an enforced one.",
    ],
    privileged: false, hostNetworkNamespace: true, hostPidNamespace: true,
  };
  const info = contractProviderInfo(report);
  return {
    id: "local-dev",
    guarantees: () => report,
    create: (input) => createSandbox(config, { ...input, provider: info }),
    resolve: (capsuleId) => resolveSandbox(config, capsuleId),
    execute: (env, command, options) => runInSandbox(env, command, options?.limits?.timeoutMs ?? command.timeoutMs ?? 60_000, { signal: options?.signal, maxOutputBytes: options?.limits?.maxOutputBytes }),
    applyFileEdit: (env, command) => applyFileEdit(env, command),
    diff: (env) => captureDiff(env),
    baseline: (env) => baselineManifest(env),
    terminate: async () => { /* the local runner kills its own process group when the command ends */ },
    destroy: (environmentId) => cleanupSandbox(config, environmentId),
    list: () => listManagedEnvironments(config),
  };
}

// ---------------------------------------------------------------- execution policy (never a silent fallback to the host)

export type ExecutionPolicyDecision =
  | { kind: "ISOLATED"; providerId: ExecutionProviderId }
  | { kind: "DEV_LOCAL"; providerId: "local-dev" }
  | { kind: "HOST_UNSAFE" }
  | { kind: "BLOCKED"; reason: string };

export interface ExecutionPolicyInput {
  mode: "production" | "development";
  /** The provider the operator configured, if any. */
  configuredProvider?: ExecutionProviderId;
  /** Whether that provider can actually run here (probed by the caller). */
  providerAvailable: boolean;
  /** Its self-reported guarantees. */
  report?: ProviderGuaranteeReport;
  sandboxParentConfigured: boolean;
  /** The explicit, obviously dangerous developer override. */
  hostExecutionOverride: boolean;
}

/**
 * The single place that decides WHERE machine work may run.
 * - production: only a provider whose OS boundary enforces filesystem and network policy; if it is missing or unavailable the answer is BLOCKED — never the host, never the development provider.
 * - development: an available provider, else the local development provider, else (only with the explicit override) the host.
 */
export function decideExecutionPolicy(input: ExecutionPolicyInput): ExecutionPolicyDecision {
  if (input.hostExecutionOverride && input.mode === "production") return { kind: "BLOCKED", reason: "host execution is never allowed in production mode; the developer override is ignored" };
  if (input.mode === "production") {
    if (!input.configuredProvider) return { kind: "BLOCKED", reason: "production mode requires an OS-isolated execution provider and none is configured" };
    if (!input.sandboxParentConfigured) return { kind: "BLOCKED", reason: "production mode requires the sandbox parent directory to be configured" };
    if (!input.providerAvailable) return { kind: "BLOCKED", reason: `the configured isolation provider "${input.configuredProvider}" is not available on this host; execution is blocked, not moved to the host` };
    const g = input.report?.guarantees ?? {};
    if (!input.report?.osBoundary || g.FILESYSTEM_ROOT_ISOLATION !== "PROVEN" || g.NETWORK_ISOLATION !== "PROVEN" || g.HOST_HOME_ISOLATION !== "PROVEN") return { kind: "BLOCKED", reason: `provider "${input.configuredProvider}" does not prove OS-level filesystem, host-home and network isolation, which production mode requires` };
    return { kind: "ISOLATED", providerId: input.configuredProvider };
  }
  if (input.configuredProvider && input.configuredProvider !== "local-dev") {
    if (input.providerAvailable && input.sandboxParentConfigured) return { kind: "ISOLATED", providerId: input.configuredProvider };
    if (!input.providerAvailable && !input.hostExecutionOverride) return { kind: "BLOCKED", reason: `the configured isolation provider "${input.configuredProvider}" is not available; not falling back silently` };
  }
  if (input.hostExecutionOverride) return { kind: "HOST_UNSAFE" };
  if (input.sandboxParentConfigured) return { kind: "DEV_LOCAL", providerId: "local-dev" };
  return { kind: "BLOCKED", reason: "no execution environment is configured (set the sandbox parent directory)" };
}
