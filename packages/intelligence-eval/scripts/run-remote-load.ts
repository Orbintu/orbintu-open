/**
 * CLOUD-MODEL-02 — remote worker load benchmark, live entry point. Development-only; never run by `pnpm test` or CI.
 * Gated behind RUN_REMOTE_LOAD=1: it sends real requests (1+2+4+8+16 = 31 by default) through the relay to the GPU worker.
 * No database, no ORBI state — one fixed, schema-constrained classification prompt, measured.
 *
 * Usage:
 *   RUN_REMOTE_LOAD=1 ORBINTU_MODEL_RELAY_URL=https://<relay> ORBINTU_MODEL_RELAY_TOKEN=<token> ORBINTU_MODEL_NAME=Qwen/Qwen3-8B \
 *     [REMOTE_LOAD_LEVELS=1,2,4,8,16] [REMOTE_LOAD_REQUESTS_PER_WORKER_SLOT=1] \
 *     pnpm --filter @orbintu/intelligence-eval exec tsx scripts/run-remote-load.ts
 *
 * Prints one JSON report. Exits 3 if any answer was not provably from REMOTE_WORKER with fallback none, 4 if any request failed,
 * 5 if any reply is structurally malformed (report.structural: malformed JSON, schema violation, missing/unexpected field, thinking leak).
 */
import { createRemoteWorkerReasoningProvider, parseMaxTokens, REMOTE_WORKER_PROVIDER_NAME } from "@orbintu/model-gateway";
import { DEFAULT_LOAD_LEVELS, runRemoteLoadBenchmark } from "../src/remote-load.js";

const PROMPT = 'Classify the demand type for this Requirement. Respond with JSON only: {"demandType":one of KNOWLEDGE|INFORMATION|JUDGMENT|EXECUTION|AUTHORITY|VERIFICATION}.\n\nRequirement: "The weekly release is scheduled for Tuesday."';
const SCHEMA = { name: "DEMAND_TYPE", schema: { type: "object", properties: { demandType: { type: "string", enum: ["KNOWLEDGE", "INFORMATION", "JUDGMENT", "EXECUTION", "AUTHORITY", "VERIFICATION"] } }, required: ["demandType"], additionalProperties: false } };

async function main() {
  if (process.env.RUN_REMOTE_LOAD !== "1") { console.error("RUN_REMOTE_LOAD=1 is required — this script sends real requests to the remote worker."); process.exit(1); }
  const levels = process.env.REMOTE_LOAD_LEVELS ? process.env.REMOTE_LOAD_LEVELS.split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0) : [...DEFAULT_LOAD_LEVELS];
  const perSlot = Number(process.env.REMOTE_LOAD_REQUESTS_PER_WORKER_SLOT ?? 1);
  const provider = createRemoteWorkerReasoningProvider({
    relayUrl: process.env.ORBINTU_MODEL_RELAY_URL ?? "",
    relayToken: process.env.ORBINTU_MODEL_RELAY_TOKEN ?? "",
    model: process.env.ORBINTU_MODEL_NAME ?? "",
    timeoutMs: process.env.ORBINTU_MODEL_TIMEOUT_MS ? Number(process.env.ORBINTU_MODEL_TIMEOUT_MS) : 300_000,
    fallback: "none",
    maxTokens: parseMaxTokens(process.env.ORBINTU_MODEL_MAX_TOKENS), // CLOUD-MODEL-06: must fit the worker's served context
    pollIntervalMs: 200,
  });
  const report = await runRemoteLoadBenchmark(provider, { prompt: PROMPT, responseSchema: SCHEMA }, {
    levels, requestsPerLevel: (c) => c * perSlot, requireSupplier: REMOTE_WORKER_PROVIDER_NAME,
    onLevel: (l) => console.error(`concurrency ${l.concurrency}: ${l.succeeded}/${l.requests} ok, rt p50 ${l.roundtripMs.p50} p95 ${l.roundtripMs.p95} ms, queue p50 ${l.queueMs.p50} ms, inference p50 ${l.inferenceMs.p50} ms, ${l.throughputRps} req/s, workers ${l.workers.join(",") || "-"}`),
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.levels.some((l) => l.supplierViolations > 0)) process.exit(3);
  if (report.levels.some((l) => l.failed > 0)) process.exit(4);
  // CLOUD-MODEL-07: structural validity is checked on the content itself, never inferred from job success.
  if (report.structural.malformed_output_count > 0) process.exit(5);
}

main().catch((error) => { console.error(error); process.exit(1); });
