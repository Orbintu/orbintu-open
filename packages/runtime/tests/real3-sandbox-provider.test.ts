import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ExecutionEnvironmentSchema } from "@orbintu/domain";
import {
  SANDBOX_PARENT_MARKER, SandboxError, applyFileEdit, assessDiff, captureDiff, cleanupSandbox, createSandbox, parseTruthRegistry, resolveSandbox, runInSandbox, sandboxEnvironmentVariables, sweepExpiredSandboxes,
  type RegisteredCommand, type SandboxConfig, type SandboxEnvironment,
} from "../src/index.js";

/**
 * REAL-3 — the LOCAL execution-environment provider, tested against real
 * temp git repositories and real child processes. Mechanism proof of
 * APPLICATION-LEVEL containment; none of this is OS/container isolation.
 */
const tmp = (label: string) => mkdtempSync(path.join(os.tmpdir(), `real3-${label}-`));
let src: string; let parent: string; let cfg: SandboxConfig; let sha1: string; let sha2: string;
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).toString().trim();
let n = 0;
const input = (over: Partial<Parameters<typeof createSandbox>[1]> = {}) => ({ capsuleId: `capsule-${++n}-${Math.random()}`, workspaceId: "00000000-0000-4000-8000-000000000001", projectId: null, resourceId: null, capabilitySet: ["command:x"], ...over });
const edit = (p: string, content = "NEW\n", extra: Partial<RegisteredCommand> = {}): RegisteredCommand => ({ file: "orbintu:file-edit", args: [], effectClass: "EXECUTE", fileEdit: { path: p, content }, allowedPaths: [p], ...extra });
const proc = (js: string, extra: Partial<RegisteredCommand> = {}): RegisteredCommand => ({ file: "node", args: ["-e", js], effectClass: "EXECUTE", ...extra });

beforeAll(() => {
  src = tmp("src");
  git(src, "init", "-q"); git(src, "config", "user.email", "t@example.test"); git(src, "config", "user.name", "t");
  mkdirSync(path.join(src, "docs")); writeFileSync(path.join(src, "docs", "target.txt"), "OLD\n");
  writeFileSync(path.join(src, "README.md"), "hello"); writeFileSync(path.join(src, ".env"), "SECRET=committed-by-mistake");
  const outside = tmp("outside"); writeFileSync(path.join(outside, "x.txt"), "outside"); symlinkSync(outside, path.join(src, "escape")); symlinkSync("README.md", path.join(src, "inside-link"));
  git(src, "add", "-A"); git(src, "commit", "-q", "-m", "one"); sha1 = git(src, "rev-parse", "HEAD");
  writeFileSync(path.join(src, "README.md"), "changed later"); git(src, "commit", "-qam", "two"); sha2 = git(src, "rev-parse", "HEAD");
  writeFileSync(path.join(src, "UNCOMMITTED.txt"), "never copied");
  parent = path.join(tmp("parent"), "sandboxes");
});
beforeEach(() => { cfg = { sourceRoot: src, parent }; });
afterAll(() => { /* temp dirs live under os.tmpdir() */ });

describe("REAL3-03/04 disposable environment from an exact commit; the primary checkout is never a working directory", () => {
  it("materializes exactly the requested COMMITTED revision, records it, and copies neither uncommitted state, credentials nor escaping links", async () => {
    const before = { head: git(src, "rev-parse", "HEAD"), status: git(src, "status", "--porcelain") };
    const env = await createSandbox(cfg, input({ baseRevision: sha1 }));
    expect(env.baseRevision).toBe(sha1); expect(env.baseRevision).not.toBe(sha2);
    expect(readFileSync(path.join(env.rootPath, "README.md"), "utf-8")).toBe("hello"); // the OLD commit, not HEAD
    expect(existsSync(path.join(env.rootPath, "UNCOMMITTED.txt"))).toBe(false);
    expect(existsSync(path.join(env.rootPath, ".env"))).toBe(false); // a committed credential file is still not copied
    expect(existsSync(path.join(env.rootPath, "escape"))).toBe(false); // symlink out of the tree removed
    expect(readFileSync(path.join(env.rootPath, "inside-link"), "utf-8")).toBe("hello"); // an internal link is kept
    expect(ExecutionEnvironmentSchema.safeParse({ ...env, homeDir: undefined }).success).toBe(false); // extra dirs are not part of the domain contract…
    const { homeDir, tmpDir, metaDir, ...contract } = env; void homeDir; void tmpDir; void metaDir;
    expect(ExecutionEnvironmentSchema.parse(contract)).toMatchObject({ networkPolicy: "DENY", permissions: { source: "READ", primaryCheckout: "NONE", production: "NONE", environmentRoot: "READ_WRITE_EXECUTE" }, cleanupState: "ACTIVE" });
    expect(JSON.stringify(contract)).not.toMatch(/docker|claude|openai|codespaces|e2b|fly\b/i); // provider-independent contract
    // the source was only READ: same HEAD, same status, no worktree metadata
    expect({ head: git(src, "rev-parse", "HEAD"), status: git(src, "status", "--porcelain") }).toEqual(before);
    expect(git(src, "worktree", "list").split("\n")).toHaveLength(1);
    // default revision = HEAD
    expect((await createSandbox(cfg, input())).baseRevision).toBe(sha2);
    // resolution is restart-safe (from persisted metadata only)
    expect((await resolveSandbox(cfg, env.environmentId ? (JSON.parse(readFileSync(path.join(env.metaDir, "environment.json"), "utf-8")) as { capsuleId: string }).capsuleId : "")).environmentId).toBe(env.environmentId);
  });

  it("refuses an unapproved parent: inside the primary checkout, containing it, or a non-empty directory it did not create; and an uncommitted revision", async () => {
    await expect(createSandbox({ sourceRoot: src, parent: path.join(src, "sandboxes") }, input())).rejects.toMatchObject({ kind: "ROOT_IS_PRIMARY" });
    await expect(createSandbox({ sourceRoot: src, parent: path.dirname(src) }, input())).rejects.toMatchObject({ kind: "ROOT_IS_PRIMARY" });
    const foreign = tmp("foreign"); writeFileSync(path.join(foreign, "keep.txt"), "important");
    await expect(createSandbox({ sourceRoot: src, parent: foreign }, input())).rejects.toMatchObject({ kind: "PARENT_NOT_APPROVED" });
    expect(readFileSync(path.join(foreign, "keep.txt"), "utf-8")).toBe("important");
    await expect(createSandbox({ sourceRoot: src, parent: "relative/path" }, input())).rejects.toMatchObject({ kind: "PARENT_NOT_APPROVED" });
    await expect(createSandbox(cfg, input({ baseRevision: "0".repeat(40) }))).rejects.toMatchObject({ kind: "BASE_NOT_COMMITTED" });
    await expect(createSandbox({ sourceRoot: path.join(src, "docs"), parent }, input())).rejects.toMatchObject({ kind: "SOURCE_NOT_REPOSITORY" });
    expect(realpathSync(parent)).not.toContain(realpathSync(src));
  });

  it("REAL3-04/05 a mutation lands ONLY in the environment; the primary file is byte-for-byte unchanged; the diff is measured from the filesystem", async () => {
    const primaryBefore = readFileSync(path.join(src, "docs", "target.txt"));
    const env = await createSandbox(cfg, input());
    const result = await applyFileEdit(env, edit("docs/target.txt", "NEW-VALUE\n", { maxWrites: 1, maxWriteBytes: 100 }));
    expect(result.exitCode).toBe(0);
    expect(readFileSync(path.join(env.rootPath, "docs", "target.txt"), "utf-8")).toBe("NEW-VALUE\n");
    expect(readFileSync(path.join(src, "docs", "target.txt")).equals(primaryBefore)).toBe(true);
    const diff = await captureDiff(env);
    expect(diff.changed).toEqual([expect.objectContaining({ path: "docs/target.txt", kind: "CHANGED", beforeBytes: 4, afterBytes: 10 })]);
    expect(assessDiff(diff, edit("docs/target.txt", "x", { maxWrites: 1, maxWriteBytes: 100 })).ok).toBe(true);
  });
});

describe("REAL3-06/07/08 file mutation is bounded: traversal, symlink escape, credentials, authorized set", () => {
  it("rejects traversal, a path outside the authorized set, a symlink escape (even created after provisioning), and credential paths", async () => {
    const env = await createSandbox(cfg, input());
    for (const p of ["../escape.txt", "docs/../../escape.txt", "/etc/passwd"]) await expect(applyFileEdit(env, edit(p, "x", { allowedPaths: [p] }))).rejects.toBeInstanceOf(SandboxError);
    await expect(applyFileEdit(env, edit("README.md", "x", { allowedPaths: ["docs/target.txt"] }))).rejects.toMatchObject({ kind: "WRITE_REFUSED" }); // real file, not authorized
    // a link planted INSIDE the environment that points outside it
    const outside = tmp("dest"); symlinkSync(outside, path.join(env.rootPath, "planted"));
    await expect(applyFileEdit(env, edit("planted/x.txt", "x", { allowedPaths: ["planted/"] }))).rejects.toMatchObject({ kind: "WRITE_REFUSED" });
    expect(existsSync(path.join(outside, "x.txt"))).toBe(false);
    symlinkSync(path.join(outside, "victim.txt"), path.join(env.rootPath, "linkfile")); writeFileSync(path.join(outside, "victim.txt"), "keep");
    await expect(applyFileEdit(env, edit("linkfile", "overwritten", { allowedPaths: ["linkfile"] }))).rejects.toBeInstanceOf(SandboxError);
    expect(readFileSync(path.join(outside, "victim.txt"), "utf-8")).toBe("keep");
    for (const p of [".env", "config/.ssh/id_rsa", "keys/server.pem", ".aws/credentials"]) await expect(applyFileEdit(env, edit(p, "x", { allowedPaths: [p] }))).rejects.toMatchObject({ kind: "WRITE_REFUSED" });
    await expect(applyFileEdit(env, edit("docs/target.txt", "x".repeat(500), { maxWriteBytes: 100 }))).rejects.toMatchObject({ kind: "WRITE_REFUSED" }); // byte budget
    expect((await captureDiff(env)).changed.filter((c) => !c.path.startsWith("planted") && c.path !== "linkfile")).toEqual([]); // nothing legitimate was touched
  });

  it("the OBSERVED diff is what is judged: an extra file, a deletion, a sensitive path and budget overruns are all violations", async () => {
    const env = await createSandbox(cfg, input());
    const cap = edit("docs/target.txt", "x", { maxWrites: 1, maxWriteBytes: 50 });
    writeFileSync(path.join(env.rootPath, "docs", "target.txt"), "ok\n");
    expect(assessDiff(await captureDiff(env), cap).ok).toBe(true);
    writeFileSync(path.join(env.rootPath, "README.md"), "extra"); // an unauthorized extra change
    let v = assessDiff(await captureDiff(env), cap);
    expect(v.ok).toBe(false); expect(v.violations.join()).toMatch(/unauthorized changed file: README.md/); expect(v.violations.join()).toMatch(/file-write budget/);
    writeFileSync(path.join(env.rootPath, ".env"), "TOKEN=1");
    v = assessDiff(await captureDiff(env), cap); expect(v.violations.join()).toMatch(/sensitive path changed: \.env/);
    const env2 = await createSandbox(cfg, input());
    execFileSync("rm", [path.join(env2.rootPath, "docs", "target.txt")]);
    expect(assessDiff(await captureDiff(env2), cap).ok).toBe(true); // deleting the authorized file is in scope…
    execFileSync("rm", [path.join(env2.rootPath, "README.md")]);
    expect(assessDiff(await captureDiff(env2), cap).violations.join()).toMatch(/unauthorized deleted file: README.md/); // …deleting another is not
  });
});

describe("REAL3-09/11/12 process boundary: environment, registered executables only, timeout/output/cancel/process tree", () => {
  const secrets = { MODEL_API_KEY: "sk-real3-secret-1", GITHUB_TOKEN: "ghp_real3secret", AWS_SECRET_ACCESS_KEY: "aws-real3", SSH_AUTH_SOCK: "/tmp/agent.sock", DATABASE_URL: "postgres://u:p@h/db", HTTPS_PROXY: "http://proxy:1", NPM_TOKEN: "npm-real3" };
  it("a child sees only the allowlist; no parent secret, token, database URL, agent socket or proxy; HOME/TMPDIR are the environment's own", async () => {
    const saved: Record<string, string | undefined> = {}; for (const [k, v] of Object.entries(secrets)) { saved[k] = process.env[k]; process.env[k] = v; }
    try {
      const env = await createSandbox(cfg, input());
      const out = await runInSandbox(env, proc("process.stdout.write(JSON.stringify(process.env))"), 10_000);
      expect(out.exitCode).toBe(0);
      const seen = JSON.parse(out.stdout) as Record<string, string>;
      for (const k of Object.keys(secrets)) expect(seen[k]).toBeUndefined();
      expect(out.stdout).not.toMatch(/real3secret|sk-real3|aws-real3|npm-real3|postgres:\/\//);
      // __CF_USER_TEXT_ENCODING is injected by macOS at exec time (verified with `env -i`); it is not inherited from this process.
      expect(Object.keys(seen).sort().every((k) => ["PATH", "HOME", "TMPDIR", "LANG", "ORBINTU_SANDBOX_ID", "__CF_USER_TEXT_ENCODING"].includes(k))).toBe(true);
      expect(seen.HOME).toBe(env.homeDir); expect(seen.TMPDIR).toBe(env.tmpDir); expect(seen.ORBINTU_SANDBOX_ID).toBe(env.environmentId);
      expect(Object.keys(sandboxEnvironmentVariables(env, { ...secrets, PATH: "/bin" })).sort()).toEqual(["HOME", "LANG", "ORBINTU_SANDBOX_ID", "PATH", "TMPDIR"]);
      const cwd = await runInSandbox(env, proc("process.stdout.write(process.cwd())"), 10_000);
      expect(realpathSync(cwd.stdout)).toBe(realpathSync(env.rootPath)); // cwd is the environment, never the source
    } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  });

  it("only exact registered executables run: no shell interpreter, no OBSERVE command, no interpolation; the registry refuses a shell at startup", async () => {
    const env = await createSandbox(cfg, input());
    for (const shell of ["sh", "bash", "zsh", "/bin/sh", "pwsh"]) await expect(runInSandbox(env, { file: shell, args: ["-c", "echo $HOME"], effectClass: "EXECUTE" }, 5_000)).rejects.toMatchObject({ kind: "EXECUTION_REFUSED" });
    await expect(runInSandbox(env, { file: "node", args: ["-e", "0"], effectClass: "OBSERVE" }, 5_000)).rejects.toMatchObject({ kind: "EXECUTION_REFUSED" });
    const literal = await runInSandbox(env, { file: "node", args: ["-e", "process.stdout.write(process.argv[1])", "$(whoami); `id` | tee /tmp/x && rm -rf /"], effectClass: "EXECUTE" }, 5_000);
    expect(literal.stdout).toBe("$(whoami); `id` | tee /tmp/x && rm -rf /"); // metacharacters are inert literals
    expect(() => parseTruthRegistry({ workspaces: { w: { root: src, commands: { c: { file: "bash", args: ["-c", "x"], effectClass: "EXECUTE" } } } } })).toThrow(/shell interpreter/);
    expect(() => parseTruthRegistry({ workspaces: { w: { root: src, commands: { c: { file: "node", args: [], effectClass: "OBSERVE", fileEdit: { path: "a", content: "b" } } } } } })).toThrow(/fileEdit requires effectClass EXECUTE/);
  });

  it("normal exit, non-zero exit, timeout, output overflow, cancellation, and a killed process TREE", async () => {
    const env = await createSandbox(cfg, input());
    expect(await runInSandbox(env, proc("process.stdout.write('ok')"), 10_000)).toMatchObject({ exitCode: 0, stdout: "ok", timedOut: false });
    expect(await runInSandbox(env, proc("process.exit(7)"), 10_000)).toMatchObject({ exitCode: 7, timedOut: false });
    expect(await runInSandbox(env, proc("setTimeout(()=>{},30000)"), 400)).toMatchObject({ exitCode: null, timedOut: true });
    expect(await runInSandbox(env, proc("process.stdout.write('x'.repeat(5000))", { maxOutputBytes: 100 }), 10_000)).toMatchObject({ exitCode: null, outputOverflow: true });
    const ac = new AbortController(); const pending = runInSandbox(env, proc("setTimeout(()=>{},30000)"), 30_000, { signal: ac.signal }); setTimeout(() => ac.abort(), 200);
    expect(await pending).toMatchObject({ exitCode: null, cancelled: true });
    // process tree: a grandchild that would outlive the parent is killed with the group on timeout
    const pidFile = path.join(env.tmpDir, "grandchild.pid");
    const tree = `const {spawn}=require('child_process');const c=spawn(process.execPath,['-e','setTimeout(()=>{},60000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setTimeout(()=>{},60000)`;
    expect((await runInSandbox(env, proc(tree), 800)).timedOut).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf-8"));
    await new Promise((r) => setTimeout(r, 300));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  });
});

describe("REAL3-22 cleanup can only ever delete an environment", () => {
  it("refuses the primary checkout, the parent, foreign directories, traversal ids, symlinks and lookalikes; deletes a genuine environment; sweeps only expired ones", async () => {
    const env = await createSandbox(cfg, input());
    const id = env.environmentId;
    const marker = path.join(realpathSync(parent), SANDBOX_PARENT_MARKER);
    for (const bad of [src, parent, "..", "../x", `${id}/../..`, "env-zzzz", "/", os.homedir(), "docs", "env-0000000000000000"]) {
      const out = await cleanupSandbox(cfg, bad).then(() => "ok", (e) => e instanceof SandboxError ? e.kind : "other");
      expect(["CLEANUP_REFUSED", "ok"]).toContain(out); // a nonexistent well-formed id is a harmless no-op
    }
    expect(existsSync(src)).toBe(true); expect(existsSync(path.join(src, "docs", "target.txt"))).toBe(true); expect(existsSync(marker)).toBe(true); expect(existsSync(env.rootPath)).toBe(true);
    // a lookalike directory (right name, no metadata) is not deleted
    const fake = path.join(realpathSync(parent), "env-abcdef0123456789"); mkdirSync(fake); writeFileSync(path.join(fake, "precious.txt"), "keep");
    await expect(cleanupSandbox(cfg, "env-abcdef0123456789")).rejects.toMatchObject({ kind: "CLEANUP_REFUSED" });
    expect(readFileSync(path.join(fake, "precious.txt"), "utf-8")).toBe("keep");
    // a symlinked "environment" pointing at an important directory is not followed
    const victim = tmp("victim"); writeFileSync(path.join(victim, "important.txt"), "keep"); const link = path.join(realpathSync(parent), "env-fedcba9876543210"); symlinkSync(victim, link);
    await expect(cleanupSandbox(cfg, "env-fedcba9876543210")).rejects.toMatchObject({ kind: "CLEANUP_REFUSED" });
    expect(readFileSync(path.join(victim, "important.txt"), "utf-8")).toBe("keep");
    // metadata that does not match its directory is refused
    const other = await createSandbox(cfg, input()); writeFileSync(path.join(other.metaDir, "environment.json"), JSON.stringify({ environment: { environmentId: "env-1111111111111111", rootPath: "/tmp/x" } }));
    await expect(cleanupSandbox(cfg, other.environmentId)).rejects.toMatchObject({ kind: "CLEANUP_REFUSED" });
    // genuine cleanup
    await cleanupSandbox(cfg, id); expect(existsSync(env.rootPath)).toBe(false); expect(existsSync(path.join(realpathSync(parent), id))).toBe(false);
    expect(existsSync(src)).toBe(true);
    // sweep: only expired
    const young = await createSandbox({ ...cfg, ttlMs: 3_600_000 }, input()); const old = await createSandbox({ ...cfg, ttlMs: 1 }, input());
    await new Promise((r) => setTimeout(r, 20));
    const removed = await sweepExpiredSandboxes(cfg);
    expect(removed).toContain(old.environmentId); expect(removed).not.toContain(young.environmentId); expect(existsSync(young.rootPath)).toBe(true);
    expect(existsSync(fake)).toBe(true); // unidentifiable directories survive a sweep
  });

  it("environment ids are deterministic per capsule and creation is idempotent (a restart resumes the same environment)", async () => {
    const i = input(); const a = await createSandbox(cfg, i); writeFileSync(path.join(a.rootPath, "docs", "target.txt"), "partially-written\n");
    const b = await createSandbox(cfg, i);
    expect(b.environmentId).toBe(a.environmentId); expect(readFileSync(path.join(b.rootPath, "docs", "target.txt"), "utf-8")).toBe("partially-written\n"); // state preserved, no silent reset
    expect((await captureDiff(b)).changed).toHaveLength(1);
  });
});

void (undefined as unknown as SandboxEnvironment); void sha2;
