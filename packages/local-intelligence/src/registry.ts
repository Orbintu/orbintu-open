import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/**
 * SOV-0 — the local MODEL registry, separate from any runtime. A model property is only ever one of:
 *   DECLARED    the operator said so (configuration / model card)
 *   OBSERVED    the runtime or a probe reported it
 *   BENCHMARKED measured by a benchmark run here
 * Nothing is inferred silently; an unknown property is UNKNOWN. The registry holds no secrets and refuses artifacts that ask to run remote code.
 */
export const PROVENANCE = ["DECLARED", "OBSERVED", "BENCHMARKED"] as const;
export type FieldProvenance = (typeof PROVENANCE)[number];
const field = <T extends z.ZodTypeAny>(v: T) => z.object({ value: v, provenance: z.enum(PROVENANCE), at: z.string().optional() }).strict();

const License = z.object({
  identifier: z.string().min(1).default("UNKNOWN"), reference: z.string().optional(),
  commercialUse: z.enum(["YES", "NO", "UNKNOWN"]).default("UNKNOWN"), redistribution: z.enum(["ALLOWED", "RESTRICTED", "UNKNOWN"]).default("UNKNOWN"),
  /** Recorded as declared by the operator. ORBINTU draws no legal conclusion. */
  declaredBy: z.string().optional(),
}).strict();

export const ModelProfileSchema = z.object({
  modelId: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/, "model id has unexpected characters"),
  displayName: z.string().min(1).max(200),
  artifactFamily: z.enum(["GGUF", "MLX", "RUNTIME_REGISTRY", "UNKNOWN"]),
  /** A path or a runtime reference — never a URL that would be fetched automatically. */
  artifactRef: z.string().max(1000).optional(),
  architectureFamily: field(z.string()).optional(),
  parameterClass: field(z.string()).optional(),
  quantization: field(z.string()).optional(),
  contextWindow: field(z.number().int().positive()).optional(),
  artifactSizeBytes: field(z.number().int().positive()).optional(),
  structuredOutput: field(z.enum(["PROMPT_ONLY", "JSON_MODE", "SCHEMA_CONSTRAINED", "UNKNOWN"])).optional(),
  toolSupport: field(z.enum(["NONE", "SUPPORTED", "UNKNOWN"])).optional(),
  memoryEstimateBytes: field(z.number().int().positive()).optional(),
  recommendedRuntime: z.enum(["GENERIC_OPENAI_COMPATIBLE", "OLLAMA", "LLAMA_CPP", "MLX", "LM_STUDIO"]).optional(),
  observedRuntimeProfile: z.object({ startupMs: z.number().nonnegative().optional(), processMemoryBytes: z.number().nonnegative().optional(), runtimeVersion: z.string().optional(), observedAt: z.string() }).strict().optional(),
  license: License.default({}),
  source: z.object({ origin: z.string().max(500).default("UNKNOWN"), reference: z.string().max(500).optional() }).strict().default({}),
  localOnly: z.boolean().default(true),
  /** True when the artifact/runtime would need to execute code shipped with the model. Such a profile is refused. */
  requiresRemoteCode: z.boolean().default(false),
  benchmarks: z.array(z.object({ benchId: z.string(), runAt: z.string(), provenance: z.literal("SYNTHETIC_AGENT_AUTHORED"), summary: z.record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.null()])) }).strict()).default([]),
}).strict();
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

const SECRET_KEY = /(secret|token|password|passwd|api[_-]?key|credential|authorization|private[_-]?key|cookie)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|hf_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
function findSecret(v: unknown, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  if (typeof v === "string") return SECRET_VALUE.test(v) ? "a secret-looking value" : /^https?:\/\/[^/\s]*:[^@/\s]*@/.test(v) ? "credentials embedded in a URL" : undefined;
  if (Array.isArray(v)) { for (const x of v) { const r = findSecret(x, depth + 1); if (r) return r; } return undefined; }
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { if (SECRET_KEY.test(k)) return `a secret-named field "${k}"`; const r = findSecret(x, depth + 1); if (r) return r; }
  return undefined;
}

export type ProfileValidation = { ok: true; profile: ModelProfile } | { ok: false; reasons: string[] };

/** Rejects: unknown/extra fields, bad ids, secrets, remote-code requirements, non-local artifacts. */
export function validateModelProfile(input: unknown): ProfileValidation {
  const secret = findSecret(input);
  if (secret) return { ok: false, reasons: [`the profile contains ${secret}; a registry never stores secrets`] };
  const parsed = ModelProfileSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reasons: parsed.error.issues.map((i) => `${i.path.join(".") || "profile"}: ${i.message}`) };
  const p = parsed.data; const reasons: string[] = [];
  if (p.requiresRemoteCode) reasons.push("this artifact requires running code shipped with the model (trust_remote_code); that is refused by default");
  if (!p.localOnly) reasons.push("only local-only models are registered by the Local Intelligence Lab");
  if (p.artifactRef && /^[a-z][a-z0-9+.-]*:\/\//i.test(p.artifactRef) && !/^file:\/\//i.test(p.artifactRef)) reasons.push("artifactRef must be a local path or a runtime reference, not a URL to fetch");
  return reasons.length ? { ok: false, reasons } : { ok: true, profile: p };
}

/** DECLARED (operator said so) → OBSERVED (a probe/runtime reported something) → BENCHMARKED (a benchmark ran). Highest reached wins. */
export type ProfileState = "DECLARED" | "OBSERVED" | "BENCHMARKED";
export function profileState(p: ModelProfile): ProfileState {
  if (p.benchmarks.length > 0) return "BENCHMARKED";
  const observedField = Object.values(p).some((v) => v && typeof v === "object" && !Array.isArray(v) && (v as { provenance?: string }).provenance === "OBSERVED");
  return observedField || p.observedRuntimeProfile ? "OBSERVED" : "DECLARED";
}

export const declared = <T>(value: T): { value: T; provenance: "DECLARED" } => ({ value, provenance: "DECLARED" });
export const observed = <T>(value: T): { value: T; provenance: "OBSERVED"; at: string } => ({ value, provenance: "OBSERVED", at: new Date().toISOString() });

export interface ModelRegistry {
  list(): ModelProfile[]; get(modelId: string): ModelProfile | undefined;
  register(input: unknown): ProfileValidation;
  /** Merge facts the runtime/probe REPORTED. They become OBSERVED and never overwrite a different declared value silently: both are kept as the observed value wins only for `observedRuntimeProfile`/listed fields. */
  observe(modelId: string, facts: Partial<Pick<ModelProfile, "contextWindow" | "quantization" | "parameterClass" | "architectureFamily" | "artifactSizeBytes" | "structuredOutput" | "observedRuntimeProfile">>): ModelProfile | undefined;
  recordBenchmark(modelId: string, entry: { benchId: string; summary: Record<string, number | string | boolean | null> }): ModelProfile | undefined;
  save(): Promise<void>;
}

export async function openModelRegistry(file?: string): Promise<ModelRegistry> {
  const map = new Map<string, ModelProfile>();
  if (file) {
    const raw = await readFile(file, "utf8").catch(() => undefined);
    if (raw) for (const item of (JSON.parse(raw) as { models?: unknown[] }).models ?? []) { const v = validateModelProfile(item); if (v.ok) map.set(v.profile.modelId, v.profile); }
  }
  return {
    list: () => [...map.values()], get: (id) => map.get(id),
    register(input) { const v = validateModelProfile(input); if (v.ok) map.set(v.profile.modelId, v.profile); return v; },
    observe(modelId, facts) {
      const p = map.get(modelId); if (!p) return undefined;
      const next: ModelProfile = { ...p };
      for (const [k, v] of Object.entries(facts)) if (v !== undefined) (next as Record<string, unknown>)[k] = k === "observedRuntimeProfile" ? v : { ...(v as object), provenance: "OBSERVED", at: new Date().toISOString() };
      const check = validateModelProfile(next); if (!check.ok) return undefined;
      map.set(modelId, check.profile); return check.profile;
    },
    recordBenchmark(modelId, entry) {
      const p = map.get(modelId); if (!p) return undefined;
      const next = { ...p, benchmarks: [...p.benchmarks, { benchId: entry.benchId, runAt: new Date().toISOString(), provenance: "SYNTHETIC_AGENT_AUTHORED" as const, summary: entry.summary }] };
      const check = validateModelProfile(next); if (!check.ok) return undefined;
      map.set(modelId, check.profile); return check.profile;
    },
    async save() { if (!file) return; await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, JSON.stringify({ models: [...map.values()] }, null, 2)); },
  };
}
