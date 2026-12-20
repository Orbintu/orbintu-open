import { describe, expect, it } from "vitest";
import { createRoutedIntelligenceCapability } from "../src/routing.js";
import type { ReasoningCandidate } from "../src/select.js";
import type { IntelligenceRequest } from "../src/capability.js";
import type { ReasoningProvider } from "../src/reasoning.js";

function provider(name: string, content: string): ReasoningProvider {
  return { name, async reason() { return { content }; } };
}

const schema = { parse: (value: unknown) => value as { ok: boolean } };

function baseRequest(overrides: Partial<IntelligenceRequest<{ ok: boolean }>> = {}): IntelligenceRequest<{ ok: boolean }> {
  return { capabilityClass: "semantic_reasoning", purpose: "test", schema, prompt: "x", ...overrides };
}

describe("createRoutedIntelligenceCapability", () => {
  it("routes to the real candidate meeting a HIGH qualityRequirement, never a lower-quality one", async () => {
    const low: ReasoningCandidate = { provider: provider("low", JSON.stringify({ ok: true })), profile: { quality: 0.3 } };
    const high: ReasoningCandidate = { provider: provider("high", JSON.stringify({ ok: true })), profile: { quality: 0.9 } };
    const capability = createRoutedIntelligenceCapability([low, high]);

    const response = await capability.run(baseRequest({ qualityRequirement: "HIGH" }));

    expect(response.providerMetadata.name).toBe("high");
    expect(response.validation.valid).toBe(true);
  });

  it("returns a real, honest validation failure — never a silent fallback — when no candidate meets the requirement", async () => {
    const onlyLow: ReasoningCandidate = { provider: provider("low", JSON.stringify({ ok: true })), profile: { quality: 0.2 } };
    const capability = createRoutedIntelligenceCapability([onlyLow]);

    const response = await capability.run(baseRequest({ qualityRequirement: "HIGH" }));

    expect(response.validation).toEqual({ valid: false, error: expect.stringContaining("no candidate provider satisfies") });
    expect(response.providerMetadata.name).toBe("NO_CANDIDATE_SATISFIES_REQUIREMENTS");
  });

  it("excludes a privacy-sensitive candidate unless privacyRequirement is SENSITIVE", async () => {
    const sensitive: ReasoningCandidate = { provider: provider("sensitive", JSON.stringify({ ok: true })), profile: { privacySensitive: true } };
    const capability = createRoutedIntelligenceCapability([sensitive]);

    const standard = await capability.run(baseRequest());
    expect(standard.validation.valid).toBe(false);

    const sensitiveAllowed = await capability.run(baseRequest({ privacyRequirement: "SENSITIVE" }));
    expect(sensitiveAllowed.providerMetadata.name).toBe("sensitive");
  });

  it("routes by real maxCost/maxLatencyMs exactly as select.ts already does, unmodified", async () => {
    const expensive: ReasoningCandidate = { provider: provider("expensive", JSON.stringify({ ok: true })), profile: { costEstimate: 5 } };
    const cheap: ReasoningCandidate = { provider: provider("cheap", JSON.stringify({ ok: true })), profile: { costEstimate: 0.01 } };
    const capability = createRoutedIntelligenceCapability([expensive, cheap]);

    const response = await capability.run(baseRequest({ costBudget: 1 }));
    expect(response.providerMetadata.name).toBe("cheap");
  });

  it("with no quality/cost/latency/privacy requirements at all, routes exactly like an unfiltered selectReasoningProvider call", async () => {
    const only: ReasoningCandidate = { provider: provider("only", JSON.stringify({ ok: true })), profile: {} };
    const capability = createRoutedIntelligenceCapability([only]);

    const response = await capability.run(baseRequest());
    expect(response.providerMetadata.name).toBe("only");
    expect(response.structuredProposal).toEqual({ ok: true });
  });
});
