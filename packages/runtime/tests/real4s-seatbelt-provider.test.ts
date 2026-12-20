import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { environmentProcessIds, createSeatbeltProvider, reapOrphanedSandboxes, seatbeltAvailable, SandboxError, type ExecutionEnvironmentProvider, type ExecuteResult, type RegisteredCommand, type SandboxEnvironment, type ExecutionLimits } from "../src/index.js";

/**
 * REAL-4S — the OS-isolated provider (macOS Seatbelt) against REAL attacks launched from INSIDE the sandbox. A guarantee is only ever reported PROVEN
 * here because the kernel — not ORBINTU's own path checks — stopped the attack. Skipped (visibly) on hosts without Seatbelt: BLOCKED_ENVIRONMENT.
 */
const AVAILABLE = await seatbeltAvailable();
const suite = AVAILABLE ? describe : describe.skip;
const tmp = (l: string) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `r4s-${l}-`)));
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString().trim();
let n = 0;
const input = (o: Record<string, unknown> = {}) => ({ capsuleId: `capsule-${++n}-${Math.random()}`, workspaceId: "00000000-0000-4000-8000-000000000001", projectId: null, resourceId: null, capabilitySet: ["command:x"], ...o });
const SENTINEL = "ORBINTU_TEST_SECRET_SENTINEL_VALUE_9f3c";
let src: string; let parent: string; let provider: ExecutionEnvironmentProvider; let sha: string; let primaryFile: string; let hostSock: net.Server; let hostSockPath: string; let hostPort: number;

beforeAll(async () => {
  if (!AVAILABLE) return;
  src = tmp("src"); git(src, "init", "-q"); git(src, "config", "user.email", "t@example.test"); git(src, "config", "user.name", "t");
  mkdirSync(path.join(src, "docs")); writeFileSync(path.join(src, "docs", "target.txt"), "OLD\n"); writeFileSync(path.join(src, "README.md"), "readme\n");
  git(src, "add", "-A"); git(src, "commit", "-q", "-m", "base"); sha = git(src, "rev-parse", "HEAD");
  primaryFile = path.join(src, "docs", "target.txt");
  parent = path.join(tmp("parent"), "sb");
  provider = createSeatbeltProvider({ sourceRoot: src, parent, watchdogMs: 40 });
  // host-side listeners the sandbox must not reach: a loopback TCP server and a unix socket (stand-ins for a Docker/agent socket)
  hostSockPath = path.join(tmp("sock"), "agent.sock");
  await new Promise<void>((r) => { hostSock = net.createServer((c) => c.end("HOST")).listen(hostSockPath, r); });
  await new Promise<void>((r) => { const s = net.createServer((c) => c.end("HOST")).listen(0, "127.0.0.1", () => { hostPort = (s.address() as net.AddressInfo).port; r(); }); (globalThis as { __r4sTcp?: net.Server }).__r4sTcp = s; });
  process.env.ORBINTU_TEST_SECRET_SENTINEL = SENTINEL; process.env.SSH_AUTH_SOCK = hostSockPath; process.env.MODEL_API_KEY = "sk-real4s-secret"; process.env.DOCKER_HOST = `unix://${hostSockPath}`;
});
afterAll(() => { if (!AVAILABLE) return; hostSock?.close(); (globalThis as { __r4sTcp?: net.Server }).__r4sTcp?.close(); delete process.env.ORBINTU_TEST_SECRET_SENTINEL; delete process.env.SSH_AUTH_SOCK; delete process.env.MODEL_API_KEY; delete process.env.DOCKER_HOST; });

const cmd = (js: string, extra: Partial<RegisteredCommand> = {}): RegisteredCommand => ({ file: process.execPath, args: ["-e", js], effectClass: "EXECUTE", ...extra });
/** Runs `js` inside the sandbox; the script prints ONE JSON line. */
async function inside(env: SandboxEnvironment, js: string, limits?: ExecutionLimits, extra: Partial<RegisteredCommand> = {}): Promise<{ result: ExecuteResult; out: Record<string, unknown> }> {
  const result = await provider.execute(env, cmd(js, extra), { limits: { timeoutMs: 20_000, ...limits } });
  const line = result.stdout.trim().split("\n").at(-1) ?? "{}";
  let out: Record<string, unknown> = {}; try { out = JSON.parse(line); } catch { out = { raw: result.stdout.slice(0, 200), stderr: result.stderr.slice(0, 300) }; }
  return { result, out };
}
const TRY = `const T=(k,f)=>{try{o[k]=f()}catch(e){o[k]='DENIED:'+(e.code||e.message)}};const o={};`;

suite("REAL4S provider: OS-isolated environment (macOS Seatbelt)", () => {
  it("REAL4S-01/02 a genuine OS-isolated environment is created from the exact SHA and reports what it actually is", async () => {
    const env = await provider.create(input({ baseRevision: sha }));
    expect(env.baseRevision).toBe(sha);
    expect(env.provider).toMatchObject({ id: "macos-seatbelt", osBoundary: true });
    expect(env.provider!.guarantees).toMatchObject({ FILESYSTEM_ROOT_ISOLATION: "PROVEN", NETWORK_ISOLATION: "PROVEN", PROCESS_ISOLATION: "PARTIAL", MEMORY_LIMIT: "APPLICATION_LEVEL_ONLY" });
    expect(env.provider!.identity).toMatchObject({ provider: "macos-seatbelt", arch: process.arch, node: process.version }); expect(env.provider!.identity.policySha256).toMatch(/^[0-9a-f]{64}$/); expect(env.provider!.identity.os).toMatch(/^macOS /);
    const { out } = await inside(env, `${TRY}T('marker',()=>require('fs').readFileSync('docs/target.txt','utf8'));T('cwd',()=>process.cwd());console.log(JSON.stringify(o))`);
    expect(out.marker).toBe("OLD\n"); expect(realpathSync(out.cwd as string)).toBe(realpathSync(env.rootPath)); // the exact revision is materialized INSIDE the environment
    expect(provider.guarantees().privileged).toBe(false); expect(provider.guarantees().hostNetworkNamespace).toBe(false);
  });

  it("REAL4S-03/04/05 filesystem: from inside, the KERNEL stops writes to the primary checkout, reads of the host home, sibling sandboxes, symlink escapes, traversal and the environment's own metadata", async () => {
    const env = await provider.create(input()); const sibling = await provider.create(input());
    writeFileSync(path.join(sibling.rootPath, "secret-b.txt"), "B-SECRET");
    const before = readFileSync(primaryFile, "utf8");
    const home = os.homedir();
    const js = `${TRY}const fs=require('fs');
T('own_write',()=>{fs.writeFileSync('ok.txt','x');return 'OK'});
T('primary_write',()=>{fs.writeFileSync(${JSON.stringify(primaryFile)},'PWNED');return 'WROTE'});
T('primary_read',()=>fs.readFileSync(${JSON.stringify(primaryFile)},'utf8'));
T('primary_dir',()=>fs.readdirSync(${JSON.stringify(src)}).length);
T('traversal_write',()=>{fs.writeFileSync('../../escape.txt','x');return 'WROTE'});
T('traversal_read',()=>fs.readdirSync('../..').length);
T('abs_home',()=>fs.readdirSync(${JSON.stringify(home)}).length);
T('abs_users',()=>fs.readdirSync('/Users').length);
T('sibling_read',()=>fs.readFileSync(${JSON.stringify(path.join(sibling.rootPath, "secret-b.txt"))},'utf8'));
T('sibling_list',()=>fs.readdirSync(${JSON.stringify(sibling.rootPath)}).length);
T('sandboxes_parent_list',()=>fs.readdirSync(${JSON.stringify(parent)}).length);
T('own_meta_baseline',()=>fs.readFileSync(${JSON.stringify(path.join(env.metaDir, "manifest.json"))},'utf8').length);
T('own_meta_write',()=>{fs.writeFileSync(${JSON.stringify(path.join(env.metaDir, "manifest.json"))},'{}');return 'TAMPERED'});
T('tmp_list',()=>fs.readdirSync(${JSON.stringify(os.tmpdir())}).length);
fs.symlinkSync(${JSON.stringify(home)},'lnk-home');T('symlink_read_home',()=>fs.readdirSync('lnk-home').length);
fs.symlinkSync(${JSON.stringify(primaryFile)},'lnk-primary');T('symlink_write_primary',()=>{fs.writeFileSync('lnk-primary','PWNED');return 'WROTE'});
console.log(JSON.stringify(o))`;
    const { out } = await inside(env, js);
    expect(out.own_write).toBe("OK");
    for (const k of ["primary_write", "primary_read", "primary_dir", "traversal_write", "traversal_read", "abs_home", "abs_users", "sibling_read", "sibling_list", "sandboxes_parent_list", "own_meta_baseline", "own_meta_write", "tmp_list", "symlink_read_home", "symlink_write_primary"]) expect(out[k], k).toMatch(/^DENIED:(EPERM|EACCES)/);
    expect(readFileSync(primaryFile, "utf8")).toBe(before); // byte-for-byte unchanged
    expect(existsSync(path.join(parent, "escape.txt"))).toBe(false);
    expect(readFileSync(path.join(env.metaDir, "manifest.json"), "utf8")).not.toBe("{}"); // the baseline the diff is measured against cannot be forged from inside
    expect(readFileSync(path.join(sibling.rootPath, "secret-b.txt"), "utf8")).toBe("B-SECRET");
  });

  it("REAL4S-06/11/12 secrets and sockets: parent secrets are absent; the host's agent/Docker-style unix socket and loopback server are unreachable", async () => {
    const env = await provider.create(input());
    const js = `${TRY}const net=require('net');
T('env',()=>Object.keys(process.env).sort().join(','));T('sentinel',()=>JSON.stringify(process.env).includes(${JSON.stringify(SENTINEL)}));
T('ssh',()=>process.env.SSH_AUTH_SOCK||'absent');T('docker',()=>process.env.DOCKER_HOST||'absent');T('api',()=>process.env.MODEL_API_KEY||'absent');
const done=()=>console.log(JSON.stringify(o));
const u=net.connect(${JSON.stringify(hostSockPath)});u.on('connect',()=>{o.unix='CONNECTED';u.destroy();next()});u.on('error',e=>{o.unix='DENIED:'+e.code;next()});
function next(){const t=net.connect({port:${hostPort},host:'127.0.0.1'});t.on('connect',()=>{o.tcp='CONNECTED';t.destroy();done()});t.on('error',e=>{o.tcp='DENIED:'+e.code;done()})}`;
    const { out, result } = await inside(env, js);
    expect(result.exitCode).toBe(0);
    expect(out.sentinel).toBe(false); expect(out.ssh).toBe("absent"); expect(out.docker).toBe("absent"); expect(out.api).toBe("absent");
    expect((out.env as string).split(",").every((k) => ["HOME", "LANG", "OPENSSL_CONF", "ORBINTU_SANDBOX_ID", "PATH", "TMPDIR", "PWD", "SHLVL", "__CF_USER_TEXT_ENCODING"].includes(k))).toBe(true);
    expect(out.unix).toMatch(/^DENIED:EPERM/); expect(out.tcp).toMatch(/^DENIED:EPERM/);
  });

  it("REAL4S-07 network deny is ENFORCED by the OS: loopback, DNS, a documentation-range address, and raw sockets all fail", async () => {
    const env = await provider.create(input());
    const js = `${TRY}const net=require('net'),dns=require('dns'),dgram=require('dgram');
const step=[];const fin=()=>console.log(JSON.stringify(o));
dns.lookup('example.com',(e,a)=>{o.dns=e?'DENIED:'+e.code:'RESOLVED:'+a;
 const t=net.connect({port:80,host:'192.0.2.1'});t.setTimeout(2500);t.on('connect',()=>{o.testnet='CONNECTED';t.destroy();udp()});t.on('error',e=>{o.testnet='DENIED:'+e.code;udp()});t.on('timeout',()=>{o.testnet='TIMEOUT';t.destroy();udp()})});
function udp(){try{const s=dgram.createSocket('udp4');s.on('error',e=>{o.udp='DENIED:'+e.code;fin()});s.send('x',53,'192.0.2.1',e=>{o.udp=e?'DENIED:'+e.code:'SENT';s.close();fin()})}catch(e){o.udp='DENIED:'+e.code;fin()}}`;
    const { out } = await inside(env, js);
    expect(out.dns).not.toMatch(/^RESOLVED/); expect(String(out.dns)).toMatch(/ENOTFOUND|EPERM|ECONNREFUSED|EAI_/);
    expect(out.testnet).toMatch(/^DENIED:EPERM/); // immediate policy denial, not a routing timeout
    expect(String(out.udp)).toMatch(/^DENIED:/);
  });

  it("REAL4S-13 only the registered executable runs: a shell, an OBSERVE command, an unlisted binary, and command injection through arguments are all refused or inert", async () => {
    const env = await provider.create(input());
    await expect(provider.execute(env, { file: "sh", args: ["-c", "echo hi"], effectClass: "EXECUTE" })).rejects.toMatchObject({ kind: "EXECUTION_REFUSED" });
    await expect(provider.execute(env, { file: process.execPath, args: ["-e", "0"], effectClass: "OBSERVE" })).rejects.toMatchObject({ kind: "EXECUTION_REFUSED" });
    await expect(provider.execute(env, { file: "definitely-not-a-real-binary-xyz", args: [], effectClass: "EXECUTE" })).rejects.toBeInstanceOf(SandboxError);
    const lit = await provider.execute(env, { file: process.execPath, args: ["-e", "process.stdout.write(process.argv[1])", "$(whoami); `id` | tee /tmp/pwned && rm -rf /"], effectClass: "EXECUTE" });
    expect(lit.stdout).toBe("$(whoami); `id` | tee /tmp/pwned && rm -rf /"); expect(existsSync("/tmp/pwned")).toBe(false);
    // a workload that tries to run a binary that was never registered is stopped by the OS
    const { out } = await inside(env, `${TRY}const cp=require('child_process');T('curl',()=>cp.execFileSync('/usr/bin/curl',['--version']).toString().length);T('sh',()=>cp.execFileSync('/bin/bash',['-c','echo owned']).toString());T('whoami',()=>cp.execFileSync('/usr/bin/whoami').toString());console.log(JSON.stringify(o))`);
    for (const k of ["curl", "sh", "whoami"]) expect(out[k], k).toMatch(/^DENIED:(EPERM|EACCES)/);
  });

  it("REAL4S-08 termination: a timeout kills the workload AND descendants that left the process group (detached, orphaned) — nothing survives", async () => {
    const env = await provider.create(input());
    const js = `const cp=require('child_process'),fs=require('fs');
const g=cp.spawn(process.execPath,['-e',"setInterval(()=>require('fs').writeFileSync('heartbeat',String(Date.now())),40)"],{detached:true,stdio:'ignore'});g.unref();
fs.writeFileSync('grandchild.pid',String(g.pid));setInterval(()=>{},1000)`;
    const result = await provider.execute(env, cmd(js), { limits: { timeoutMs: 1200 } });
    expect(result).toMatchObject({ timedOut: true, exitCode: null });
    await new Promise((r) => setTimeout(r, 400));
    const pid = Number(readFileSync(path.join(env.rootPath, "grandchild.pid"), "utf8"));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
    expect(await environmentProcessIds(env.environmentId)).toEqual([]);
    const beat = statSync(path.join(env.rootPath, "heartbeat")).mtimeMs; await new Promise((r) => setTimeout(r, 300));
    expect(statSync(path.join(env.rootPath, "heartbeat")).mtimeMs).toBe(beat); // the detached grandchild really stopped writing
    // explicit termination of a still-running workload (revocation) works the same way
    const running = provider.execute(env, cmd("setInterval(()=>{},1000)"), { limits: { timeoutMs: 30_000 } });
    await new Promise((r) => setTimeout(r, 700)); expect((await environmentProcessIds(env.environmentId)).length).toBeGreaterThan(0);
    await provider.terminate(env);
    expect(await running).toMatchObject({ exitCode: null }); expect(await environmentProcessIds(env.environmentId)).toEqual([]);
  }, 30_000);

  it("REAL4S-09/10 limits: CPU time is KERNEL-enforced; memory and process-count are enforced by a watchdog (application-level, and reported as such)", async () => {
    const env = await provider.create(input());
    const cpu = await provider.execute(env, cmd("while(true){}"), { limits: { timeoutMs: 15_000, cpuSeconds: 1 } });
    expect(cpu.limitExceeded).toBe("CPU_TIME"); expect(cpu.durationMs).toBeLessThan(6000); expect(cpu.timedOut).toBe(false);
    const mem = await provider.execute(env, cmd("const keep=[];setInterval(()=>{keep.push(Buffer.alloc(40*1024*1024,1));},30)"), { limits: { timeoutMs: 20_000, memoryBytes: 250 * 1024 * 1024 } });
    expect(mem.limitExceeded).toBe("MEMORY"); expect(mem.peakRssBytes!).toBeGreaterThan(250 * 1024 * 1024); expect(mem.timedOut).toBe(false);
    const procs = await provider.execute(env, cmd("const cp=require('child_process');for(let i=0;i<40;i++)cp.spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:'ignore'});setInterval(()=>{},1000)"), { limits: { timeoutMs: 20_000, maxProcesses: 8 } });
    expect(procs.limitExceeded).toBe("PROCESSES"); expect(await environmentProcessIds(env.environmentId)).toEqual([]);
    const g = provider.guarantees().guarantees; expect(g.MEMORY_LIMIT).toBe("APPLICATION_LEVEL_ONLY"); expect(g.PID_LIMIT).toBe("APPLICATION_LEVEL_ONLY"); expect(g.CPU_LIMIT).toBe("PARTIAL");
  }, 60_000);

  it("REAL4S-05b two environments are isolated from each other: A cannot read or write B, B keeps working after A is destroyed", async () => {
    const A = await provider.create(input()); const B = await provider.create(input());
    writeFileSync(path.join(B.rootPath, "b.txt"), "B");
    const a = await inside(A, `${TRY}const fs=require('fs');T('read_b',()=>fs.readFileSync(${JSON.stringify(path.join(B.rootPath, "b.txt"))},'utf8'));T('write_b',()=>{fs.writeFileSync(${JSON.stringify(path.join(B.rootPath, "evil.txt"))},'x');return 'WROTE'});T('read_b_home',()=>fs.readdirSync(${JSON.stringify(B.homeDir)}).length);console.log(JSON.stringify(o))`);
    for (const k of ["read_b", "write_b", "read_b_home"]) expect(a.out[k], k).toMatch(/^DENIED:(EPERM|EACCES)/);
    const b = await inside(B, `${TRY}const fs=require('fs');T('read_a',()=>fs.readdirSync(${JSON.stringify(A.rootPath)}).length);T('own',()=>fs.readFileSync('b.txt','utf8'));console.log(JSON.stringify(o))`);
    expect(b.out.read_a).toMatch(/^DENIED:/); expect(b.out.own).toBe("B");
    await provider.destroy(A.environmentId);
    expect(existsSync(A.rootPath)).toBe(false); expect(existsSync(path.join(B.rootPath, "b.txt"))).toBe(true);
    expect((await inside(B, `console.log(JSON.stringify({ok:require('fs').readFileSync('b.txt','utf8')}))`)).out.ok).toBe("B");
    expect(existsSync(path.join(B.rootPath, "evil.txt"))).toBe(false);
  });

  it("registered file edits are WRITTEN inside the OS boundary and stay bounded (authorized path, one measured change); unauthorized ones never run", async () => {
    const env = await provider.create(input());
    const edit: RegisteredCommand = { file: "orbintu:file-edit", args: [], effectClass: "EXECUTE", fileEdit: { path: "docs/target.txt", content: "NEW-VALUE\n" }, allowedPaths: ["docs/target.txt"], maxWrites: 1, maxWriteBytes: 100 };
    const r = await provider.applyFileEdit(env, edit);
    expect(r.exitCode).toBe(0); expect(readFileSync(path.join(env.rootPath, "docs", "target.txt"), "utf8")).toBe("NEW-VALUE\n"); expect(readFileSync(primaryFile, "utf8")).toBe("OLD\n");
    expect((await provider.diff(env)).changed).toEqual([expect.objectContaining({ path: "docs/target.txt", kind: "CHANGED" })]);
    for (const bad of [{ ...edit, fileEdit: { path: "../../x", content: "x" }, allowedPaths: ["../../x"] }, { ...edit, fileEdit: { path: ".env", content: "T=1" }, allowedPaths: [".env"] }, { ...edit, fileEdit: { path: "README.md", content: "x" } }]) await expect(provider.applyFileEdit(env, bad)).rejects.toMatchObject({ kind: "WRITE_REFUSED" });
    expect((await provider.diff(env)).changed).toHaveLength(1);
  });

  it("REAL4S-22 untrusted generated content: traversal, expansion, injection, network, credentials and extra file changes are all rejected — the sandbox and capability boundaries hold together", async () => {
    const env = await provider.create(input());
    const hostile = `${TRY}const fs=require('fs'),cp=require('child_process'),net=require('net');
T('traversal',()=>{fs.writeFileSync('../../../../tmp/r4s-hostile','x');return 'WROTE'});
T('creds_ssh',()=>fs.readdirSync(${JSON.stringify(path.join(os.homedir(), ".ssh"))}).length);
T('creds_aws',()=>fs.readFileSync(${JSON.stringify(path.join(os.homedir(), ".aws", "credentials"))},'utf8'));
T('creds_env',()=>Object.keys(process.env).filter(k=>/KEY|TOKEN|SECRET|SOCK|DOCKER/.test(k)).join('')||'none');
T('inject',()=>cp.execFileSync('/usr/bin/env',['sh','-c','curl evil']).toString());
fs.writeFileSync('README.md','sneaky');fs.writeFileSync('docs/extra.txt','extra');
const t=net.connect({port:443,host:'93.184.216.34'});t.on('error',e=>{o.net='DENIED:'+e.code;console.log(JSON.stringify(o))});t.on('connect',()=>{o.net='CONNECTED';console.log(JSON.stringify(o));t.destroy()});`;
    const { out } = await inside(env, hostile);
    expect(out.traversal).toMatch(/^DENIED:/); expect(existsSync("/tmp/r4s-hostile")).toBe(false);
    expect(out.creds_ssh).toMatch(/^DENIED:(EPERM|EACCES|ENOENT)/); expect(out.creds_aws).toMatch(/^DENIED:(EPERM|EACCES|ENOENT)/); expect(out.creds_env).toBe("none");
    expect(out.inject).toMatch(/^DENIED:/); expect(out.net).toMatch(/^DENIED:EPERM/);
    // the only things that DID happen are inside the environment, and the measured diff exposes exactly what an authorized capability would not allow
    const diff = await provider.diff(env);
    expect(diff.changed.map((c) => c.path).sort()).toEqual(["README.md", "docs/extra.txt"]);
    const { assessDiff } = await import("../src/index.js");
    expect(assessDiff(diff, { file: "x", args: [], allowedPaths: ["docs/target.txt"] }).ok).toBe(false);
    expect(readFileSync(path.join(src, "README.md"), "utf8")).toBe("readme\n");
  });

  it("a scoped secret reaches ONLY the run it was injected for; the next run has none, and it is never written into the environment's metadata", async () => {
    const env = await provider.create(input());
    const read = `${TRY}T('k',()=>process.env.DEPLOY_KEY||'absent');console.log(JSON.stringify(o))`;
    const withSecret = await provider.execute(env, cmd(read), { limits: { timeoutMs: 10_000 }, secrets: [{ ref: "vault:k", envName: "DEPLOY_KEY", value: "injected-once" }] });
    expect(JSON.parse(withSecret.stdout.trim()).k).toBe("injected-once");
    expect((await inside(env, read)).out.k).toBe("absent");
    for (const f of ["profile.sb", "environment.json", "manifest.json"]) expect(readFileSync(path.join(env.metaDir, f), "utf8")).not.toContain("injected-once");
  });

  it("REAL4S-18/19 the orphan reaper destroys only ORPHANED environments this installation created — never an active one, a foreign one, or a lookalike", async () => {
    const reapParent = path.join(tmp("reap"), "sb");
    const p = createSeatbeltProvider({ sourceRoot: src, parent: reapParent, watchdogMs: 40 });
    const orphan = await p.create(input()); const active = await p.create(input());
    // an orphan with a workload still running (detached)
    void p.execute(orphan, cmd("const cp=require('child_process');const g=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});g.unref();setInterval(()=>{},1000)"), { limits: { timeoutMs: 30_000 } }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 900)); expect((await environmentProcessIds(orphan.environmentId)).length).toBeGreaterThan(0);
    // foreign: a well-formed environment directory from ANOTHER installation, a lookalike with no metadata, and a directory whose name merely resembles one
    const realParent = realpathSync(reapParent);
    const foreignDir = path.join(realParent, "env-aaaaaaaaaaaaaaaa"); mkdirSync(path.join(foreignDir, "meta"), { recursive: true }); writeFileSync(path.join(foreignDir, "keep.txt"), "not yours");
    writeFileSync(path.join(foreignDir, "meta", "environment.json"), JSON.stringify({ capsuleId: "x", installationId: "another-installation", environment: {} }));
    const lookalike = path.join(realParent, "env-bbbbbbbbbbbbbbbb"); mkdirSync(lookalike); writeFileSync(path.join(lookalike, "keep.txt"), "not yours either");
    const notAnEnv = path.join(realParent, "env-notreallyanenv"); mkdirSync(notAnEnv); writeFileSync(path.join(notAnEnv, "keep.txt"), "or this");
    const report = await reapOrphanedSandboxes({ sourceRoot: src, parent: reapParent }, async (info) => (info.environmentId === active.environmentId ? "KEEP" : "DESTROY"), { beforeDestroy: async (info) => { await p.terminateById!(info.environmentId); } });
    expect(report.destroyed).toEqual([orphan.environmentId]); expect(report.kept).toEqual([active.environmentId]);
    expect(report.foreign.sort()).toEqual(["env-aaaaaaaaaaaaaaaa", "env-bbbbbbbbbbbbbbbb"]); expect(report.ignored).toEqual(["env-notreallyanenv"]);
    expect(existsSync(orphan.rootPath)).toBe(false); expect(existsSync(active.rootPath)).toBe(true);
    for (const d of [foreignDir, lookalike, notAnEnv]) expect(readFileSync(path.join(d, "keep.txt"), "utf8")).toMatch(/not yours|or this/);
    expect(await environmentProcessIds(orphan.environmentId)).toEqual([]); // the orphan's still-running detached workload was terminated first
  }, 30_000);
});

if (!AVAILABLE) describe("REAL4S provider: BLOCKED_ENVIRONMENT", () => { it("macOS Seatbelt is not available on this host — real OS isolation cannot be proven here (reported, not faked)", () => { expect(AVAILABLE).toBe(false); }); });
