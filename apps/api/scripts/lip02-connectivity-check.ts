#!/usr/bin/env tsx
/**
 * LIP-02 — Bounded Provider Connectivity Proof.
 *
 * Proves exactly one thing:
 *
 *   APP -> MODEL GATEWAY -> ANTHROPIC -> VALID RESPONSE -> TELEMETRY
 *   -> COST ACCOUNTING -> BUDGET ENFORCEMENT
 *
 * This is deliberately NOT an R/B/I/O evaluation — it calls the real
 * `createLiveReasoningProvider()` gate directly (the exact same real
 * function `apps/api/src/runtime.ts` uses for every production
 * reasoning call), bypassing ORBI's Signal/Need/Requirement pipeline
 * entirely. A successful response here proves connectivity only, per
 * this phase's own instruction — never R quality, B quality, I
 * quality, O quality, user value, or learning.
 *
 * Usage:
 *   set -a; source apps/api/.env; set +a
 *   pnpm --filter api exec tsx scripts/lip02-connectivity-check.ts
 *
 * Never prints MODEL_API_KEY. Makes exactly one real network call.
 */
import { createLiveReasoningProvider, NO_PROVIDER_NAME, BudgetExceededError } from "@orbintu/model-gateway";
import { AnthropicApiError } from "@orbintu/model-gateway";

async function main() {
  const provider = createLiveReasoningProvider();

  if (provider.name === NO_PROVIDER_NAME) {
    console.log(JSON.stringify({ LIVE_PROVIDER_CONNECTIVITY: "FAILED", reason: "gate refused — credential and/or MODEL_MAX_COST_PER_WINDOW not both present" }, null, 2));
    process.exitCode = 1;
    return;
  }

  const startedAt = Date.now();
  try {
    const result = await provider.reason({ prompt: "Reply with exactly one word: pong" });
    const latencyMs = Date.now() - startedAt;
    const raw = result.raw as { model?: string; stop_reason?: string } | undefined;

    console.log(
      JSON.stringify(
        {
          LIVE_PROVIDER_CONNECTIVITY: "PROVEN",
          providerClass: provider.name,
          modelReturnedByProvider: raw?.model ?? "(not present in response)",
          content: result.content,
          usage: result.usage ?? null,
          costEstimateUsd: result.costEstimate ?? null,
          costEstimateNote: result.costEstimate === undefined ? "no priced entry for this model — cost intentionally not fabricated" : undefined,
          latencyMs,
          budgetCeilingUsd: Number(process.env.MODEL_MAX_COST_PER_WINDOW ?? "0"),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    if (error instanceof BudgetExceededError) {
      console.log(JSON.stringify({ LIVE_PROVIDER_CONNECTIVITY: "FAILED", reason: "BudgetExceededError", spent: error.spent, limit: error.limit, latencyMs }, null, 2));
    } else if (error instanceof AnthropicApiError) {
      console.log(JSON.stringify({ LIVE_PROVIDER_CONNECTIVITY: "FAILED", reason: "AnthropicApiError", status: error.status, body: error.body, latencyMs }, null, 2));
    } else {
      console.log(JSON.stringify({ LIVE_PROVIDER_CONNECTIVITY: "FAILED", reason: String(error), latencyMs }, null, 2));
    }
    process.exitCode = 1;
  }
}

main();
