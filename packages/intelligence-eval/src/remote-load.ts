import type { ReasoningProvider, SupplierProvenance } from "@orbintu/model-gateway";
import { addStructuralCounts, classifyOutput, emptyStructuralCounts, type StructuralCounts } from "./structural-validation.js";

/**
 * CLOUD-MODEL-02 — remote supplier load benchmark. Fires N identical requests CONCURRENTLY at one `ReasoningProvider` for each concurrency level
 * and records what the provider's own provenance reports (queue / inference / round-trip ms, tokens, worker, model, provider). A read-only
 * measurement outside the kernel: nothing here parses meaning or touches ORBI state. `requireSupplier` makes any answer that is not provably
 * from that supplier (with fallback "none") count as a violation, so a local fallback can never be measured as remote capacity.
 */
export const DEFAULT_LOAD_LEVELS = [1, 2, 4, 8, 16] as const;

export interface LoadRequestSample {
  ok: boolean;
  /** Client-side wall time for this request. */
  wallMs: number;
  provenance?: SupplierProvenance;
  errorName?: string;
  /** CLOUD-MODEL-07: structural check of the returned CONTENT against the request's schema (never inferred from job success). */
  structural?: StructuralCounts;
}

export interface LoadLevelResult {
  concurrency: number;
  requests: number;
  succeeded: number;
  failed: number;
  failuresByKind: Record<string, number>;
  supplierViolations: number;
  /** Time from the first request's start to the last request's end, and completed requests per second over it. */
  levelWallMs: number;
  throughputRps: number;
  wallMs: Percentiles;
  queueMs: Percentiles;
  inferenceMs: Percentiles;
  roundtripMs: Percentiles;
  inputTokens: number;
  outputTokens: number;
  workers: string[];
  models: string[];
  providers: string[];
  /** CLOUD-MODEL-07: explicit structural validity of every successful reply at this level. */
  structural: StructuralCounts;
}

export interface Percentiles { p50: number | null; p95: number | null; max: number | null }

export interface RemoteLoadReport {
  levels: LoadLevelResult[];
  requireSupplier?: string;
  /** CLOUD-MODEL-07: all levels' structural counts summed. */
  structural: StructuralCounts;
  /** No failures, no supplier violations and no malformed outputs at any level. */
  clean: boolean;
}

function percentiles(xs: readonly number[]): Percentiles {
  if (!xs.length) return { p50: null, p95: null, max: null };
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
  return { p50: at(50), p95: at(95), max: s[s.length - 1]! };
}

const nums = (samples: readonly LoadRequestSample[], f: (p: SupplierProvenance) => number | undefined) =>
  samples.map((s) => (s.provenance ? f(s.provenance) : undefined)).filter((n): n is number => typeof n === "number");

export async function runRemoteLoadBenchmark(
  provider: ReasoningProvider,
  request: { prompt: string; responseSchema?: { name: string; schema: unknown } },
  options: { levels?: readonly number[]; requestsPerLevel?: (concurrency: number) => number; requireSupplier?: string; onLevel?: (r: LoadLevelResult) => void } = {},
): Promise<RemoteLoadReport> {
  const levels: LoadLevelResult[] = [];
  for (const concurrency of options.levels ?? DEFAULT_LOAD_LEVELS) {
    const n = options.requestsPerLevel?.(concurrency) ?? concurrency;
    const levelStart = Date.now();
    // Exactly `concurrency` requests in flight at once; `n` requests in total.
    const samples: LoadRequestSample[] = [];
    let next = 0;
    const lane = async () => {
      while (next < n) {
        next += 1;
        const t = Date.now();
        try {
          const r = await provider.reason({ prompt: request.prompt, ...(request.responseSchema ? { responseSchema: request.responseSchema } : {}) });
          const structural = classifyOutput(r.content, request.responseSchema?.schema);
          samples.push({ ok: true, wallMs: Date.now() - t, structural, ...(r.metadata?.provenance ? { provenance: r.metadata.provenance } : {}) });
        } catch (error) {
          samples.push({ ok: false, wallMs: Date.now() - t, errorName: (error as Error)?.name ?? "Error" });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, lane));
    const levelWallMs = Date.now() - levelStart;
    const ok = samples.filter((s) => s.ok);
    const failuresByKind: Record<string, number> = {};
    for (const s of samples) if (!s.ok) failuresByKind[s.errorName!] = (failuresByKind[s.errorName!] ?? 0) + 1;
    const violation = (s: LoadRequestSample) => !!options.requireSupplier && s.ok && (s.provenance?.provider !== options.requireSupplier || s.provenance?.fallback !== "none");
    const uniq = (f: (p: SupplierProvenance) => string | undefined) => [...new Set(ok.map((s) => (s.provenance ? f(s.provenance) : undefined)).filter((x): x is string => !!x))].sort();
    const result: LoadLevelResult = {
      concurrency, requests: samples.length, succeeded: ok.length, failed: samples.length - ok.length, failuresByKind,
      supplierViolations: samples.filter(violation).length,
      levelWallMs, throughputRps: levelWallMs > 0 ? Math.round((ok.length / (levelWallMs / 1000)) * 100) / 100 : 0,
      wallMs: percentiles(ok.map((s) => s.wallMs)),
      queueMs: percentiles(nums(ok, (p) => p.queueMs)), inferenceMs: percentiles(nums(ok, (p) => p.inferenceMs)), roundtripMs: percentiles(nums(ok, (p) => p.roundtripMs)),
      inputTokens: nums(ok, (p) => p.inputTokens).reduce((a, b) => a + b, 0), outputTokens: nums(ok, (p) => p.outputTokens).reduce((a, b) => a + b, 0),
      workers: uniq((p) => p.workerId), models: uniq((p) => p.servedModel), providers: uniq((p) => p.provider),
      structural: ok.reduce((acc, s) => addStructuralCounts(acc, s.structural ?? emptyStructuralCounts()), emptyStructuralCounts()),
    };
    levels.push(result); options.onLevel?.(result);
  }
  const structural = levels.reduce((acc, l) => addStructuralCounts(acc, l.structural), emptyStructuralCounts());
  return { levels, ...(options.requireSupplier ? { requireSupplier: options.requireSupplier } : {}), structural, clean: levels.every((l) => l.failed === 0 && l.supplierViolations === 0 && l.structural.malformed_output_count === 0) };
}
