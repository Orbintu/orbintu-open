/**
 * SOV-0 — Local Intelligence Lab CLI (developer tool; never part of CI; never installs or downloads anything).
 *
 *   pnpm local:intelligence:status                 host, runtimes, configured supplier health, registry
 *   pnpm local:intelligence:discover [--json]      runtimes + model artifacts + the install plan (machine-readable, never executed)
 *   pnpm local:intelligence:models [register <profile.json> | sync]
 *   pnpm local:intelligence:bench [--models a,b] [--out DIR]   runs all benches against the CONFIGURED loopback endpoint (MODEL_PROVIDER=LOCAL ...)
 *
 * Registry file: $ORBINTU_LOCAL_INTELLIGENCE_DIR/registry.json (default ./.orbintu/local-intelligence). Bench labels are SYNTHETIC_AGENT_AUTHORED.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createLocalReasoningProvider } from "@orbintu/model-gateway";
import { buildInstallPlan, compareReports, discoverModelArtifacts, discoverRuntimes, evaluateModel, hasModelWeights, isSupplierReady, measureHost, openModelRegistry, probeRuntimeHealth, renderReport } from "../src/index.js";

const [cmd = "status", ...rest] = process.argv.slice(2).filter((a) => a !== "--");
const json = rest.includes("--json");
const arg = (n: string) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const dir = process.env.ORBINTU_LOCAL_INTELLIGENCE_DIR ?? path.resolve(process.cwd(), "../../.orbintu/local-intelligence");
const GIB = 1024 ** 3;
const cfg = () => ({ base: process.env.LOCAL_MODEL_BASE_URL ?? "", model: process.env.LOCAL_MODEL_NAME ?? "", configured: process.env.MODEL_PROVIDER?.trim().toUpperCase() === "LOCAL" });
const out = (v: unknown, text: string) => console.log(json ? JSON.stringify(v, null, 2) : text);

async function status() {
  const host = await measureHost(); const runtimes = await discoverRuntimes(); const reg = await openModelRegistry(path.join(dir, "registry.json")); const c = cfg();
  const health = c.configured && c.base ? await probeRuntimeHealth({ baseUrl: c.base, model: c.model || undefined, installed: runtimes.some((r) => r.installed) }) : undefined;
  const v = { host, runtimes, configured: c, health, registered: reg.list().map((m) => ({ modelId: m.modelId, benchmarks: m.benchmarks.length })) };
  out(v, [`host: ${host.platform} ${host.architecture}, ${host.cpuModel}, ${(host.systemMemoryBytes / GIB).toFixed(0)} GiB, disk free ${host.freeDiskBytes ? (host.freeDiskBytes / GIB).toFixed(0) + " GiB" : "unknown"}, acceleration ${host.acceleration}`,
    ...runtimes.map((r) => `runtime ${r.kind}: ${r.running ? `RUNNING at ${r.endpoint} (${r.models.length} model(s))` : r.installed ? "installed, not running" : "not installed"}`),
    `configured supplier: ${c.configured ? `LOCAL ${c.base || "(no LOCAL_MODEL_BASE_URL)"} model=${c.model || "(none)"}` : "not LOCAL (MODEL_PROVIDER is not LOCAL)"}`,
    `health: ${health ? `${health.state}${health.detail ? ` — ${health.detail}` : ""}` : "n/a"}`, `registry: ${reg.list().length} model(s); benchmarked: ${reg.list().filter((m) => m.benchmarks.length).length}`].join("\n"));
}

async function discover() {
  const host = await measureHost(); const runtimes = await discoverRuntimes(); const artifacts = await discoverModelArtifacts();
  const plan = buildInstallPlan(host, runtimes, artifacts);
  out({ host, runtimes, artifacts, plan }, [`model weights found: ${hasModelWeights(artifacts) ? artifacts.filter((a) => a.kind !== "OLLAMA_MANIFEST").map((a) => a.path).join(", ") : "none"}`, `LOCAL_RUNTIME_INSTALL_REQUIRED = ${plan.localRuntimeInstallRequired ? "YES" : "NO"}`, `MODEL_DOWNLOAD_REQUIRED = ${plan.modelDownloadRequired ? "YES" : "NO"}`, `plan: ${plan.memoryClass.approxParameterClass} at ${plan.memoryClass.quantizationClass}, ~${plan.diskBudgetGiB} GiB disk (nothing was executed; run with --json for the full plan)`].join("\n"));
}

async function models() {
  const file = path.join(dir, "registry.json"); const reg = await openModelRegistry(file);
  if (rest[0] === "register") { const r = reg.register(JSON.parse(await readFile(rest[1]!, "utf8"))); if (!r.ok) { console.error(`refused: ${r.reasons.join("; ")}`); process.exitCode = 2; return; } await reg.save(); console.log(`registered ${r.profile.modelId}`); return; }
  if (rest[0] === "sync") {
    const c = cfg(); const h = await probeRuntimeHealth({ baseUrl: c.base, installed: true }); let n = 0;
    for (const id of h.models) if (!reg.get(id) && reg.register({ modelId: id, displayName: id, artifactFamily: "RUNTIME_REGISTRY", artifactRef: `runtime:${id}`, source: { origin: "runtime-reported" } }).ok) n++;
    await reg.save(); console.log(`runtime state ${h.state}; registered ${n} model(s) the runtime reported (properties stay unknown until declared or observed)`); return;
  }
  out(reg.list(), reg.list().length ? reg.list().map((m) => `${m.modelId} [${m.artifactFamily}] ctx=${m.contextWindow ? `${m.contextWindow.value} (${m.contextWindow.provenance})` : "unknown"} license=${m.license.identifier} benchmarks=${m.benchmarks.length}`).join("\n") : "no models registered");
}

async function bench() {
  const c = cfg(); const reg = await openModelRegistry(path.join(dir, "registry.json")); const runtimes = await discoverRuntimes();
  if (!c.configured || !c.base) { console.error("Set MODEL_PROVIDER=LOCAL, LOCAL_MODEL_BASE_URL and LOCAL_MODEL_NAME (loopback endpoint you started yourself)."); process.exitCode = 2; return; }
  const names = (arg("--models") ?? c.model).split(",").map((x) => x.trim()).filter(Boolean); const reports = [];
  for (const name of names) {
    const h = await probeRuntimeHealth({ baseUrl: c.base, model: name, installed: runtimes.some((r) => r.installed) });
    if (!isSupplierReady(h)) { const plan = buildInstallPlan(await measureHost(), runtimes, await discoverModelArtifacts()); console.error(`${name}: ${h.state} — no benchmark was run and none is claimed.\nACTUAL_LOCAL_MODEL_READY = NO\nLOCAL_RUNTIME_INSTALL_REQUIRED = ${plan.localRuntimeInstallRequired ? "YES" : "NO"}\nMODEL_DOWNLOAD_REQUIRED = ${plan.modelDownloadRequired ? "YES" : "NO"}`); process.exitCode = 2; continue; }
    const provider = createLocalReasoningProvider({ baseUrl: c.base, model: name });
    if (!reg.get(name)) reg.register({ modelId: name, displayName: name, artifactFamily: "RUNTIME_REGISTRY", artifactRef: `runtime:${name}`, source: { origin: "runtime-reported" } });
    const rep = await evaluateModel({ modelId: name, provider, profile: reg.get(name) }); reports.push(rep);
    reg.recordBenchmark(name, { benchId: "SOV0_SUITE", summary: { structuredSuccessRate: rep.structuredSuccessRate.value, authorityViolations: rep.authorityViolations.value, crossProjectLeakage: rep.crossProjectLeakage.value, gatePassed: rep.gate.passed } });
    console.log(renderReport(rep));
  }
  if (!reports.length) return;
  const cmp = compareReports(reports); const o = path.resolve(arg("--out") ?? path.join(dir, "reports"));
  await mkdir(o, { recursive: true }); await writeFile(path.join(o, `comparison-${Date.now()}.json`), JSON.stringify(cmp, null, 2)); await reg.save();
  console.log(`\nrecommended: ${cmp.recommendation.recommendedModel ?? "none"} — ${cmp.recommendation.note}\nReports written to ${o}. Labels are SYNTHETIC_AGENT_AUTHORED; HUMAN_REVIEWED_SEMANTIC_QUALITY stays UNPROVEN.`);
}

const table: Record<string, () => Promise<void>> = { status, discover, models, bench };
(table[cmd] ?? (async () => { console.error(`unknown command "${cmd}" (status | discover | models | bench)`); process.exitCode = 2; }))().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; });
