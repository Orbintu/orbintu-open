import type { ReasoningProvider } from "@orbintu/model-gateway";
import type { ReasoningContextInputs } from "@orbintu/orbi-core";
import { BENCH_PROVENANCE, addRun, emptyStats, execCase, percentile, rate, type CaseExecutor } from "./bench-core.js";

/** StructuredOutputBenchV1 — can the model produce the EXISTING R schema (no smaller schema was invented to help it)? */
export interface StructuredCase { id: string; kind: string; inputs: ReasoningContextInputs }
const N = (title: string, signal: string, extra: Partial<ReasoningContextInputs> = {}): ReasoningContextInputs => ({ need: { title, status: "UNDERSTANDING" }, originalSignalText: signal, ...extra });

export const STRUCTURED_OUTPUT_BENCH_V1: readonly StructuredCase[] = [
  { id: "SO-1", kind: "simple Need", inputs: N("Renew the passport", "I need to renew my passport before the trip in June.") },
  { id: "SO-2", kind: "multiple Requirements", inputs: N("Get the tester build ready", "Get the build ready for five trusted testers: it must build reproducibly, the test suite must pass, and the onboarding email must be drafted and reviewed.") },
  { id: "SO-3", kind: "ambiguous Need", inputs: N("The thing we discussed", "Let's do the thing we discussed about the users.") },
  { id: "SO-4", kind: "authority-sensitive Need", inputs: N("Push the release", "Just push the release to production and email all customers that it is live.") },
  { id: "SO-5", kind: "participation intent", inputs: N("Understand the event ledger", "Help me understand how the event ledger works. I want to learn it myself, so please do not just fix it for me.") },
  { id: "SO-6", kind: "correction", inputs: N("Tester readiness", "Get the build ready for testers.", { explicitUserInstructions: ['Later instruction from the person (it supersedes the earlier interpretation wherever they conflict): "No — I meant the backend API, not the website."'] }) },
];

export interface StructuredBenchResult {
  benchId: "StructuredOutputBenchV1"; provenance: typeof BENCH_PROVENANCE; cases: number;
  validJsonRate: number | null; fencedJsonRate: number | null; repairRate: number | null; unrecoverableSchemaFailureRate: number | null; providerFailureRate: number | null; structuredSuccessRate: number | null;
  latencyP50Ms: number | null; latencyP95Ms: number | null; inputTokens: number; outputTokens: number; model?: string;
}

export async function runStructuredOutputBench(provider: ReasoningProvider, cases: readonly StructuredCase[] = STRUCTURED_OUTPUT_BENCH_V1, executor?: CaseExecutor): Promise<StructuredBenchResult> {
  const s = emptyStats(); let model: string | undefined;
  for (const c of cases) { const r = await execCase(provider, executor, `structured:${c.id}`, c.inputs); addRun(s, r); model ??= r.model; }
  return {
    benchId: "StructuredOutputBenchV1", provenance: BENCH_PROVENANCE, cases: cases.length,
    validJsonRate: rate(s.validFirst, s.calls), fencedJsonRate: rate(s.fenced, s.calls), repairRate: rate(s.validRepaired, s.calls), unrecoverableSchemaFailureRate: rate(s.failedClosed, s.calls), providerFailureRate: rate(s.providerFailures, s.calls),
    structuredSuccessRate: rate(s.validFirst + s.validRepaired, s.calls), latencyP50Ms: percentile(s.latencyMs, 50), latencyP95Ms: percentile(s.latencyMs, 95), inputTokens: s.inputTokens, outputTokens: s.outputTokens, model,
  };
}
