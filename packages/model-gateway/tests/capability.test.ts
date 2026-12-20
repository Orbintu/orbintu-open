import { describe, expect, it } from "vitest";
import { createIntelligenceCapability, INTELLIGENCE_CAPABILITY_CLASSES } from "../src/index.js";
import type { ReasoningProvider, StructuredOutputValidator } from "../src/index.js";

function providerReturning(content: string, extras: { usage?: { inputTokens?: number }; costEstimate?: number } = {}): ReasoningProvider {
  return {
    name: "test-provider",
    async reason() {
      return { content, ...extras };
    },
  };
}

/** A minimal real validator matching the exact shape a Zod schema's own `.parse` has — proves the interface is satisfied structurally, without this package depending on Zod. */
function requireShape<T>(check: (value: unknown) => T): StructuredOutputValidator<T> {
  return { parse: check };
}

const requirementProposalSchema = requireShape<{ description: string; confidence: number }>((value) => {
  if (typeof value !== "object" || value === null) throw new Error("not an object");
  const obj = value as Record<string, unknown>;
  if (typeof obj.description !== "string") throw new Error("missing description");
  if (typeof obj.confidence !== "number" || obj.confidence < 0 || obj.confidence > 1) throw new Error("invalid confidence");
  return { description: obj.description, confidence: obj.confidence };
});

describe("INTELLIGENCE_CAPABILITY_CLASSES", () => {
  it("names the real six capability classes from the frozen model", () => {
    expect(INTELLIGENCE_CAPABILITY_CLASSES).toEqual([
      "semantic_reasoning",
      "requirement_derivation",
      "hypothesis_analysis",
      "evidence_synthesis",
      "structured_classification",
      "planning_analysis",
    ]);
  });
});

describe("createIntelligenceCapability", () => {
  it("parses valid JSON provider output through the caller's real schema and reports a real, successful validation", async () => {
    const capability = createIntelligenceCapability(providerReturning('{"description": "Passport valid 6+ months", "confidence": 0.8}', { costEstimate: 0.002 }));

    const response = await capability.run({
      capabilityClass: "requirement_derivation",
      purpose: "Derive a Requirement from the Need",
      schema: requirementProposalSchema,
      prompt: "real, bounded prompt text",
    });

    expect(response.validation).toEqual({ valid: true });
    expect(response.structuredProposal).toEqual({ description: "Passport valid 6+ months", confidence: 0.8 });
    expect(response.providerMetadata).toEqual({ name: "test-provider" });
    expect(response.costEstimate).toBe(0.002);
    expect(response.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("reports a real validation failure, with no structuredProposal, when the provider output is not valid JSON", async () => {
    const capability = createIntelligenceCapability(providerReturning("not json at all"));

    const response = await capability.run({
      capabilityClass: "semantic_reasoning",
      purpose: "x",
      schema: requirementProposalSchema,
      prompt: "p",
    });

    expect(response.validation.valid).toBe(false);
    expect(response.structuredProposal).toBeUndefined();
    if (!response.validation.valid) {
      expect(response.validation.error).toContain("not valid JSON");
    }
  });

  it("reports a real validation failure, with no structuredProposal, when JSON parses but fails the caller's real schema", async () => {
    const capability = createIntelligenceCapability(providerReturning('{"description": "x", "confidence": 5}'));

    const response = await capability.run({
      capabilityClass: "hypothesis_analysis",
      purpose: "x",
      schema: requirementProposalSchema,
      prompt: "p",
    });

    expect(response.validation.valid).toBe(false);
    expect(response.structuredProposal).toBeUndefined();
    if (!response.validation.valid) {
      expect(response.validation.error).toContain("did not match the requested schema");
    }
  });

  it("never mutates or retries on invalid output — one real provider call per run()", async () => {
    let callCount = 0;
    const provider: ReasoningProvider = {
      name: "counting",
      async reason() {
        callCount += 1;
        return { content: "not json" };
      },
    };
    const capability = createIntelligenceCapability(provider);
    await capability.run({ capabilityClass: "planning_analysis", purpose: "x", schema: requirementProposalSchema, prompt: "p" });
    expect(callCount).toBe(1);
  });

  it("never encodes capabilityClass into the real request sent to the provider — the provider only ever sees the real prompt", async () => {
    let seenPrompt: string | undefined;
    const provider: ReasoningProvider = {
      name: "spy",
      async reason(request) {
        seenPrompt = request.prompt;
        return { content: "{}" };
      },
    };
    const capability = createIntelligenceCapability(provider);
    await capability.run({
      capabilityClass: "evidence_synthesis",
      purpose: "x",
      schema: requireShape((v) => v),
      prompt: "exactly this real prompt",
    });
    expect(seenPrompt).toBe("exactly this real prompt");
  });

  it("carries real provider-reported usage through to the response", async () => {
    const capability = createIntelligenceCapability(providerReturning("{}", { usage: { inputTokens: 42 } }));
    const response = await capability.run({
      capabilityClass: "structured_classification",
      purpose: "x",
      schema: requireShape((v) => v),
      prompt: "p",
    });
    expect(response.usage).toEqual({ inputTokens: 42 });
  });
});
