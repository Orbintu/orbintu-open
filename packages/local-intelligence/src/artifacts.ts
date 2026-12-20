import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, stat, lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * SOV-0 — model ARTIFACT discovery. Only known model locations and directories the operator names are looked at, to a small depth;
 * the home directory is never crawled. Files are stat()ed, never read or hashed, and nothing is executed or uploaded.
 * A model directory that ships code (Python, shell) is flagged: local artifacts are untrusted input.
 */
export interface DiscoveredArtifact { kind: "GGUF" | "MLX" | "OLLAMA_MANIFEST"; path: string; sizeBytes?: number; name: string; customCodePresent: boolean; note?: string }

export const DEFAULT_MODEL_DIRS = (home = os.homedir()) => [path.join(home, ".ollama", "models"), path.join(home, ".lmstudio", "models"), path.join(home, ".cache", "lm-studio", "models"), path.join(home, ".cache", "huggingface", "hub"), path.join(home, "Library", "Application Support", "Jan", "data", "models")];
const CODE_FILE = /\.(py|sh|js|mjs|ts|pl|rb|command|so|dylib)$/i;
const MAX_DEPTH = 4; const MAX_ENTRIES = 5000;

export async function discoverModelArtifacts(dirs: readonly string[] = DEFAULT_MODEL_DIRS()): Promise<DiscoveredArtifact[]> {
  const found: DiscoveredArtifact[] = []; let budget = MAX_ENTRIES;
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || budget <= 0) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const names = entries.map((e) => e.name);
    const code = names.some((n) => CODE_FILE.test(n));
    if (names.includes("config.json") && names.some((n) => n.endsWith(".safetensors")) ) found.push({ kind: "MLX", path: dir, name: path.basename(dir), customCodePresent: code, note: code ? "ships code files; never executed by ORBINTU" : undefined });
    for (const e of entries) {
      if (--budget <= 0) return;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue; // never follow links out of the model location
      if (e.isDirectory()) { if (e.name === "manifests" && dir.includes(".ollama")) found.push({ kind: "OLLAMA_MANIFEST", path: p, name: "ollama manifests", customCodePresent: false }); await walk(p, depth + 1); }
      else if (/\.gguf$/i.test(e.name)) { const s = await lstat(p).catch(() => undefined); found.push({ kind: "GGUF", path: p, name: e.name, sizeBytes: s?.size, customCodePresent: false }); }
    }
  }
  for (const d of dirs) { const s = await stat(d).catch(() => undefined); if (s?.isDirectory()) await walk(d, 0); }
  return found;
}

export const hasModelWeights = (a: readonly DiscoveredArtifact[]) => a.some((x) => x.kind === "GGUF" || x.kind === "MLX");

// ------------------------------------------------------------------ verification of ONE authorized artifact (SOV-0A)

export interface ArtifactVerification { path: string; exists: boolean; sizeBytes?: number; sizeMatches?: boolean; ggufMagic?: boolean; sha256?: string; sha256Matches?: boolean; ok: boolean; problems: string[] }

/** The one place a model file is read: to verify an artifact the operator explicitly authorized against the size and SHA-256 its publisher lists. Never called by discovery. */
export async function verifyArtifact(o: { path: string; expectedSizeBytes?: number; expectedSha256?: string }): Promise<ArtifactVerification> {
  const problems: string[] = []; const st = await stat(o.path).catch(() => undefined);
  if (!st?.isFile()) return { path: o.path, exists: false, ok: false, problems: ["the file does not exist"] };
  const sizeMatches = o.expectedSizeBytes === undefined ? undefined : st.size === o.expectedSizeBytes; if (sizeMatches === false) problems.push(`size ${st.size} != expected ${o.expectedSizeBytes}`);
  const head = await new Promise<Buffer>((resolve, reject) => { const chunks: Buffer[] = []; const r = createReadStream(o.path, { start: 0, end: 3 }); r.on("data", (c) => chunks.push(Buffer.from(c))); r.on("end", () => resolve(Buffer.concat(chunks))); r.on("error", reject); });
  const ggufMagic = head.toString("ascii") === "GGUF"; if (!ggufMagic) problems.push("not a GGUF file (bad magic)");
  const sha256 = await new Promise<string>((resolve, reject) => { const h = createHash("sha256"); const r = createReadStream(o.path); r.on("data", (c) => h.update(c)); r.on("end", () => resolve(h.digest("hex"))); r.on("error", reject); });
  const sha256Matches = o.expectedSha256 === undefined ? undefined : sha256 === o.expectedSha256.toLowerCase(); if (sha256Matches === false) problems.push("SHA-256 does not match the published value");
  return { path: o.path, exists: true, sizeBytes: st.size, sizeMatches, ggufMagic, sha256, sha256Matches, ok: problems.length === 0, problems };
}
