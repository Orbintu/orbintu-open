import { describe, expect, it } from "vitest";
import { createIntelligenceCapability } from "../src/capability.js";
import { createLiveReasoningProvider } from "../src/live.js";

/**
 * INT-04's actual live-provider proof — deliberately opt-in, never run
 * by default `pnpm test`/CI. Requires all three of:
 *   RUN_LIVE_MODEL_SMOKE_TEST=1   (explicit intent to spend real money)
 *   MODEL_PROVIDER + MODEL_API_KEY (a real credential)
 *   MODEL_MAX_COST_PER_WINDOW      (an approved spending ceiling)
 *
 * None of these are set anywhere in this repository, its CI config, or
 * this environment — so this suite is currently, correctly, SKIPPED.
 * This is the exact INT-04 stop condition: the surrounding execution
 * gate (createLiveReasoningProvider, timeout+budget composition) is
 * fully built and tested against fake providers (see live.test.ts);
 * only the real network call itself is gated on a credential and
 * budget nobody has configured or authorized.
 */
const liveTestEnabled =
  process.env.RUN_LIVE_MODEL_SMOKE_TEST === "1" &&
  !!process.env.MODEL_PROVIDER &&
  !!process.env.MODEL_API_KEY &&
  !!process.env.MODEL_MAX_COST_PER_WINDOW;

describe.skipIf(!liveTestEnabled)("live provider smoke test (REAL network call, REAL spend — opt-in only)", () => {
  it("gets a real response from the configured live provider for one trivial, low-cost prompt", async () => {
    const provider = createLiveReasoningProvider();
    const result = await provider.reason({ prompt: 'Reply with exactly one word: "pong".' });
    expect(result.content.toLowerCase()).toContain("pong");
  });

  it("REAL-1: one tiny STRUCTURED request through the production capability boundary — real invocation, parsed output, real model/request metadata, and no credential anywhere in the result", async () => {
    const provider = createLiveReasoningProvider();
    const out = await createIntelligenceCapability(provider).run<{ word: string }>({
      capabilityClass: "structured_classification", purpose: "live smoke", prompt: 'Respond with ONLY this JSON object and nothing else: {"word":"pong"}',
      schema: { parse: (v: unknown) => { if (v && typeof v === "object" && typeof (v as { word?: unknown }).word === "string") return v as { word: string }; throw new Error("bad shape"); } },
    });
    expect(out.validation.valid).toBe(true);
    expect(out.structuredProposal?.word.toLowerCase()).toBe("pong");
    expect(out.providerMetadata.name).not.toBe("NO_PROVIDER_CONFIGURED");
    expect(typeof out.modelMetadata?.model).toBe("string");
    expect(JSON.stringify(out)).not.toContain(process.env.MODEL_API_KEY!);
  });
});

describe("live provider smoke test gating", () => {
  it("is currently skipped in this environment — no live credential or approved budget is configured", () => {
    expect(liveTestEnabled).toBe(false);
  });
});
