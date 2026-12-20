import { describe, expect, it } from "vitest";
import { CapabilityBeliefSchema } from "../src/index.js";

function validBelief(overrides: Record<string, unknown> = {}) {
  return {
    capability: "Deploy to staging",
    scope: { level: "PROJECT", scopeRef: "22222222-2222-4222-8222-222222222222" },
    understands: true,
    reasons: true,
    decides: false,
    executes: false,
    verifies: true,
    wantsToParticipate: true,
    wantsToLearn: false,
    wantsToDelegate: true,
    confidence: 0.7,
    evidenceRefs: ["33333333-3333-4333-8333-333333333333"],
    freshness: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("CapabilityBeliefSchema — valid shapes", () => {
  it("parses a fully-specified belief", () => {
    expect(() => CapabilityBeliefSchema.parse(validBelief())).not.toThrow();
  });

  it("every capacity/preference flag is independently optional", () => {
    const minimal = {
      capability: "Review pull requests",
      scope: { level: "USER" },
      confidence: 0.5,
      freshness: "2026-01-01T00:00:00.000Z",
    };
    const parsed = CapabilityBeliefSchema.parse(minimal);
    expect(parsed.evidenceRefs).toEqual([]);
    expect(parsed.understands).toBeUndefined();
    expect(parsed.wantsToDelegate).toBeUndefined();
  });
});

describe("CapabilityBeliefSchema — never a personality/trait profile", () => {
  it("rejects any field outside the fixed operational vocabulary (.strict())", () => {
    const withTrait = validBelief({ personality: "disorganized" });
    expect(() => CapabilityBeliefSchema.parse(withTrait)).toThrow();
  });

  it("has no field capable of naming a personality, identity, or trait — only fixed capacity/preference booleans", () => {
    const fieldNames = Object.keys(CapabilityBeliefSchema.shape);
    const traitLike = fieldNames.filter((name) => /trait|personality|identity|character/i.test(name));
    expect(traitLike).toEqual([]);
  });
});

describe("CapabilityBeliefSchema — confidence bounds", () => {
  it("rejects confidence above 1", () => {
    expect(() => CapabilityBeliefSchema.parse(validBelief({ confidence: 1.5 }))).toThrow();
  });

  it("rejects confidence below 0", () => {
    expect(() => CapabilityBeliefSchema.parse(validBelief({ confidence: -0.1 }))).toThrow();
  });
});

describe("CapabilityBeliefSchema — scoped like every other learning shape", () => {
  it("reuses LearningScopeSchema rather than a second scope concept", () => {
    expect(() => CapabilityBeliefSchema.parse(validBelief({ scope: { level: "NOT_A_REAL_LEVEL" } }))).toThrow();
  });
});
