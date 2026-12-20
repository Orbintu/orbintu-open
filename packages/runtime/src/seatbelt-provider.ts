import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { promisify } from "node:util";
import {
  SandboxError, baselineManifest, captureDiff, cleanupSandbox, createSandbox, isShellInterpreter, listManagedEnvironments, prepareFileEdit, resolveSandbox, type SandboxConfig, type SandboxEnvironment,
} from "./sandbox.js";
import { contractProviderInfo, type ExecuteOptions, type ExecuteResult, type ExecutionEnvironmentProvider, type ExecutionLimits, type ProviderGuaranteeReport } from "./execution-provider.js";
import type { RegisteredCommand } from "./truth.js";

const execFileAsync = promisify(execFile);
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * REAL-4S — an OPERATING-SYSTEM isolated provider: Apple Seatbelt (`sandbox-exec`),
 * a kernel-enforced mandatory-access-control sandbox. Filesystem and network
 * policy are enforced by the kernel, not by ORBINTU's path checks.
 *
 * What this is NOT: a container or VM. There is no PID namespace, no separate
 * user, no kernel memory or per-sandbox process quota on this platform (measured;
 * see docs/reality/REAL4S_HOST_CAPABILITY_MAP.md). Those are reported as what
 * they are. The CLI is deprecated by Apple; the mechanism is what macOS uses to
 * sandbox its own services.
 */
export interface SeatbeltOptions extends SandboxConfig {
  /** Default limits when a command declares none. */
  defaultLimits?: ExecutionLimits;
  /** Extra executables the workload may run (absolute paths). Default: none beyond the command itself and the fixed limit wrapper. */
  extraExec?: readonly string[];
  /** Polling interval of the resource watchdog. */
  watchdogMs?: number;
}

export async function seatbeltAvailable(): Promise<boolean> {
  if (process.platform !== "darwin" || !existsSync(SANDBOX_EXEC)) return false;
  try { await execFileAsync(SANDBOX_EXEC, ["-p", "(version 1)(deny default)(allow process-exec*)(allow file-read*)(allow sysctl-read)(allow mach-lookup)", "/usr/bin/true"], { timeout: 10_000 }); return true; } catch { return false; }
}

const esc = (p: string) => p.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

function ancestors(p: string): string[] {
  const out = ["/"]; let cur = "";
  for (const part of p.split("/").filter(Boolean).slice(0, -1)) { cur += `/${part}`; out.push(cur); }
  return out;
}

/** Read-only locations a dynamically linked runtime needs. System files come from `system.sb`; nothing under the user's home is listed unless the runtime itself lives there. */
function runtimeReadPaths(exe: string): string[] {
  const paths = new Set<string>();
  paths.add(nodePath.dirname(nodePath.dirname(exe))); // the install prefix of the executable
  for (const p of ["/opt/homebrew/Cellar", "/opt/homebrew/opt", "/usr/local/Cellar", "/usr/local/opt"]) if (existsSync(p)) paths.add(realpathSync(p));
  return [...paths];
}

export interface ProfileInput { env: Pick<SandboxEnvironment, "rootPath" | "homeDir" | "tmpDir">; exe: string; extraExec: readonly string[] }

/** The complete policy for one run, as data. Pure, so it can be hashed, logged and tested. */
export function buildSeatbeltProfile({ env, exe, extraExec }: ProfileInput): string {
  const exec = [exe, ...extraExec].map((e) => `(literal "${esc(e)}")`).join(" ");
  const meta = ancestors(env.rootPath).map((a) => `(literal "${esc(a)}")`).join(" ");
  const rw = [env.rootPath, env.homeDir, env.tmpDir].map((p) => `(subpath "${esc(p)}")`).join(" ");
  const ro = runtimeReadPaths(exe).map((p) => `(subpath "${esc(p)}")`).join(" ");
  return [
    "(version 1)", "(deny default)", '(import "system.sb")',
    // Forking is allowed (real tools spawn children) but EXEC is restricted to the registered executable(s): a child can only ever be an allowed binary.
    "(allow process-fork)", `(allow process-exec* ${exec})`,
    `(allow file-read-metadata ${meta})`,
    `(allow file-read* ${rw} ${ro} (subpath "/Library/Keychains") (subpath "/System/Library/Keychains"))`,
    `(allow file-write* ${rw})`,
    '(allow mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc") (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent") (global-name "com.apple.ocspd"))',
    "(deny network*)", // loopback, unix sockets, DNS and the internet alike
    "(deny process-info* (target others))", "(deny signal (target others))",
  ].join("\n");
}

function resolveExecutable(file: string, hostPath: string | undefined): string {
  if (nodePath.isAbsolute(file)) { if (!existsSync(file)) throw new SandboxError("EXECUTION_REFUSED", `executable "${file}" does not exist`); return realpathSync(file); }
  if (file.includes("/")) throw new SandboxError("EXECUTION_REFUSED", "a relative path is not an executable name");
  for (const dir of (hostPath ?? "").split(":").filter(Boolean)) { const candidate = nodePath.join(dir, file); try { if (statSync(candidate).isFile()) return realpathSync(candidate); } catch { /* next */ } }
  throw new SandboxError("EXECUTION_REFUSED", `executable "${file}" was not found`);
}

interface PsRow { pid: number; ppid: number; pgid: number; rssKb: number }
async function psTable(): Promise<PsRow[]> {
  const { stdout } = await execFileAsync("/bin/ps", ["-axo", "pid=,ppid=,pgid=,rss="], { maxBuffer: 8_000_000 });
  return stdout.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((c) => c.length === 4 && c.every(Number.isFinite)).map(([pid, ppid, pgid, rssKb]) => ({ pid: pid!, ppid: ppid!, pgid: pgid!, rssKb: rssKb! }));
}
function descendants(rows: readonly PsRow[], root: number): Set<number> {
  const out = new Set<number>([root]); let grew = true;
  while (grew) { grew = false; for (const r of rows) if (!out.has(r.pid) && out.has(r.ppid)) { out.add(r.pid); grew = true; } }
  return out;
}
/** Every live process carrying this environment's marker in its environment — including orphaned/detached descendants that left the process group. */
async function processesForEnvironment(environmentId: string): Promise<number[]> {
  const { stdout } = await execFileAsync("/bin/ps", ["eww", "-ax", "-o", "pid=,command="], { maxBuffer: 64_000_000 }).catch(() => ({ stdout: "" }));
  const needle = `ORBINTU_SANDBOX_ID=${environmentId}`;
  const pids: number[] = [];
  for (const line of stdout.split("\n")) { const m = /^\s*(\d+)\s/.exec(line); if (m && line.includes(needle) && Number(m[1]) !== process.pid) pids.push(Number(m[1])); }
  return pids;
}
/** Live process ids carrying an environment's marker (exported for the reaper and for tests). */
export const environmentProcessIds = processesForEnvironment;
const kill = (pid: number) => { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } };

/** SIGKILL everything belonging to the environment until nothing is left (bounded). */
async function terminateEnvironment(environmentId: string, seen: Iterable<number> = []): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    const pids = new Set<number>([...(await processesForEnvironment(environmentId))]);
    const alive = [...seen].filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
    for (const p of alive) pids.add(p);
    if (pids.size === 0) return;
    for (const p of pids) kill(p);
    await new Promise((r) => setTimeout(r, 40));
  }
}

function sh(v: number): string { return String(Math.max(1, Math.floor(v))); }
/**
 * The fixed, HOST-side limit wrapper: it applies the kernel CPU-time limit and then `exec`s `sandbox-exec` (resource limits survive `exec`). It runs OUTSIDE the
 * sandbox, so the sandboxed workload is never given a shell. Arguments are POSITIONAL parameters, never interpolated into the script text.
 */
const LIMIT_WRAPPER = 'ulimit -t "$1"; shift; exec "$@"';
/** The fixed in-sandbox writer for registered file edits. */
const WRITE_SCRIPT = 'const fs=require("fs"),p=require("path");const a=process.argv.slice(1);const t=p.resolve(process.cwd(),a[0]);fs.mkdirSync(p.dirname(t),{recursive:true});fs.writeFileSync(t+".orbintu-tmp",Buffer.from(a[1],"base64"));fs.renameSync(t+".orbintu-tmp",t);';

export function createSeatbeltProvider(options: SeatbeltOptions): ExecutionEnvironmentProvider {
  const osVersion = (() => { try { return `${execFileSync("/usr/bin/sw_vers", ["-productVersion"]).toString().trim()} (${execFileSync("/usr/bin/sw_vers", ["-buildVersion"]).toString().trim()})`; } catch { return "unknown"; } })();
  const policyDigest = createHash("sha256").update(buildSeatbeltProfile({ env: { rootPath: "<root>", homeDir: "<home>", tmpDir: "<tmp>" }, exe: "<exe>", extraExec: [] }) + LIMIT_WRAPPER).digest("hex");
  const report: ProviderGuaranteeReport = {
    providerId: "macos-seatbelt", environmentType: "An isolated copy of your repository inside an operating-system sandbox (macOS Seatbelt)", osBoundary: true,
    guarantees: {
      FILESYSTEM_ROOT_ISOLATION: "PROVEN", HOST_HOME_ISOLATION: "PROVEN", HOST_SOCKET_ISOLATION: "PROVEN", ENVIRONMENT_ISOLATION: "PROVEN", NETWORK_ISOLATION: "PROVEN",
      PROCESS_ISOLATION: "PARTIAL", PROCESS_TERMINATION: "PROVEN", CPU_LIMIT: "PARTIAL", MEMORY_LIMIT: "APPLICATION_LEVEL_ONLY", PID_LIMIT: "APPLICATION_LEVEL_ONLY",
      EXECUTION_TIMEOUT: "PROVEN", OUTPUT_LIMIT: "PROVEN", SECRET_ISOLATION: "PROVEN", RESOURCE_SCOPE: "PROVEN", AUTHORITY_ENFORCEMENT: "PROVEN", IN_FLIGHT_REVOCATION: "PROVEN",
    },
    identity: { provider: "macos-seatbelt", os: `macOS ${osVersion}`, arch: process.arch, node: process.version, policySha256: policyDigest },
    limitations: [
      "This is an operating-system sandbox (macOS Seatbelt), not a container or virtual machine.",
      "There is no separate process namespace: the workload shares the host's process table (it cannot signal or inspect other processes, but it is not in its own namespace).",
      "There is no kernel memory limit and no per-sandbox process-count limit on this platform: those are enforced by a watchdog outside the sandbox, which can be outrun by a very fast allocation.",
      "CPU is limited by a kernel CPU-time limit, not by a rate quota.",
      "System files (such as /etc/passwd) and the installed runtime are readable inside the sandbox; the user's home directory and other environments are not.",
      "The sandbox tool is deprecated by Apple; a Linux container provider is the intended production target.",
    ],
    privileged: false, hostNetworkNamespace: false, hostPidNamespace: true,
  };
  const info = contractProviderInfo(report);
  const watchdogMs = options.watchdogMs ?? 100;
  const seen = new Map<string, Set<number>>();

  async function run(env: SandboxEnvironment, command: RegisteredCommand, runOptions: ExecuteOptions): Promise<ExecuteResult> {
    if (isShellInterpreter(command.file)) throw new SandboxError("EXECUTION_REFUSED", "a shell interpreter is never an execution capability");
    if (command.effectClass === "OBSERVE") throw new SandboxError("EXECUTION_REFUSED", "an OBSERVE command is not an execution capability");
    const exe = resolveExecutable(command.file, process.env.PATH);
    const limits: ExecutionLimits = { ...options.defaultLimits, ...command.limits, ...(command.timeoutMs ? { timeoutMs: command.timeoutMs } : {}), ...runOptions.limits };
    const timeoutMs = limits.timeoutMs ?? 60_000; const cap = limits.maxOutputBytes ?? command.maxOutputBytes ?? 200_000;
    const profile = buildSeatbeltProfile({ env, exe, extraExec: options.extraExec ?? [] });
    const profileFile = nodePath.join(env.metaDir, "profile.sb");
    await writeFile(profileFile, profile, { mode: 0o600 }); await chmod(profileFile, 0o600);
    const childEnv: Record<string, string> = { PATH: `${nodePath.dirname(exe)}:/usr/bin:/bin`, HOME: env.homeDir, TMPDIR: env.tmpDir, LANG: "C", ORBINTU_SANDBOX_ID: env.environmentId, OPENSSL_CONF: "/dev/null" };
    for (const s of runOptions.secrets ?? []) childEnv[s.envName] = s.value;
    const cpu = limits.cpuSeconds ?? Math.ceil(timeoutMs / 1000) + 5;
    const args = ["-c", LIMIT_WRAPPER, "sh", sh(cpu), SANDBOX_EXEC, "-f", profileFile, exe, ...command.args];

    return new Promise<ExecuteResult>((resolve, reject) => {
      const started = Date.now();
      if (runOptions.signal?.aborted) { resolve({ exitCode: null, stdout: "", stderr: "", timedOut: false, durationMs: 0, cancelled: true }); return; }
      const child = spawn("/bin/sh", args, { cwd: env.rootPath, env: childEnv, shell: false, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      const tracked = seen.get(env.environmentId) ?? new Set<number>(); seen.set(env.environmentId, tracked);
      if (child.pid) tracked.add(child.pid);
      let stdout = ""; let stderr = ""; let bytes = 0; let overflow = false; let timedOut = false; let cancelled = false; let settled = false;
      let limitExceeded: ExecuteResult["limitExceeded"]; let peakRss = 0; let peakProcs = 1;
      const killAll = () => { void terminateEnvironment(env.environmentId, tracked); try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
      const take = (which: "out" | "err") => (chunk: Buffer) => { bytes += chunk.length; if (bytes > cap) { if (!overflow) { overflow = true; killAll(); } return; } if (which === "out") stdout += chunk.toString(); else stderr += chunk.toString(); };
      child.stdout.on("data", take("out")); child.stderr.on("data", take("err"));
      const timer = setTimeout(() => { timedOut = true; killAll(); }, timeoutMs);
      const onAbort = () => { cancelled = true; killAll(); };
      runOptions.signal?.addEventListener("abort", onAbort, { once: true });
      // Resource watchdog, OUTSIDE the sandbox. Kernel enforcement is not available for memory or process count on this platform, so this is application-level and says so.
      const watcher = setInterval(async () => {
        if (settled || !child.pid) return;
        try {
          const rows = await psTable(); const tree = descendants(rows, child.pid);
          for (const p of tree) tracked.add(p);
          let rss = 0; for (const r of rows) if (tree.has(r.pid)) rss += r.rssKb * 1024;
          peakRss = Math.max(peakRss, rss); peakProcs = Math.max(peakProcs, tree.size);
          if (limits.memoryBytes && rss > limits.memoryBytes && !limitExceeded) { limitExceeded = "MEMORY"; killAll(); }
          else if (limits.maxProcesses && tree.size > limits.maxProcesses && !limitExceeded) { limitExceeded = "PROCESSES"; killAll(); }
        } catch { /* a missed poll is not a violation */ }
      }, watchdogMs);
      child.on("error", (e) => { if (settled) return; settled = true; clearTimeout(timer); clearInterval(watcher); reject(e); });
      child.on("close", (code, signal) => {
        if (settled) return; settled = true; clearTimeout(timer); clearInterval(watcher); runOptions.signal?.removeEventListener("abort", onAbort);
        // Whatever the workload left behind — including descendants that changed process group — dies with the run.
        void terminateEnvironment(env.environmentId, tracked).finally(() => {
          const cpuKilled = signal === "SIGXCPU" || code === 152; // 128 + SIGXCPU(24)
          resolve({
            exitCode: timedOut || overflow || cancelled || limitExceeded || cpuKilled ? null : code, stdout, stderr, timedOut, durationMs: Date.now() - started,
            ...(overflow ? { outputOverflow: true } : {}), ...(cancelled ? { cancelled: true } : {}), ...(cpuKilled && !limitExceeded ? { limitExceeded: "CPU_TIME" as const } : limitExceeded ? { limitExceeded } : {}),
            peakRssBytes: peakRss, peakProcesses: peakProcs,
          });
        });
      });
    });
  }

  return {
    id: "macos-seatbelt",
    guarantees: () => report,
    create: (input) => createSandbox(options, { ...input, provider: info }),
    resolve: (capsuleId) => resolveSandbox(options, capsuleId),
    execute: (env, command, opts = {}) => run(env, command, opts),
    async applyFileEdit(env, command, opts = {}) {
      const prepared = await prepareFileEdit(env, command); // every guard, host-side, before anything runs
      // The WRITE itself happens inside the OS boundary, with a fixed script and literal arguments.
      const result = await run(env, { file: process.execPath, args: ["-e", WRITE_SCRIPT, prepared.relPath, Buffer.from(prepared.content).toString("base64")], effectClass: "EXECUTE", timeoutMs: 20_000 }, opts);
      return { ...result, stdout: result.exitCode === 0 ? `wrote ${prepared.relPath} (${prepared.bytes} bytes)` : result.stdout };
    },
    diff: (env) => captureDiff(env),
    baseline: (env) => baselineManifest(env),
    async terminate(env) { await terminateEnvironment(env.environmentId, seen.get(env.environmentId) ?? []); },
    async terminateById(environmentId) { await terminateEnvironment(environmentId, seen.get(environmentId) ?? []); },
    async destroy(environmentId) { await terminateEnvironment(environmentId, seen.get(environmentId) ?? []); seen.delete(environmentId); await cleanupSandbox(options, environmentId); },
    list: () => listManagedEnvironments(options),
  };
}
