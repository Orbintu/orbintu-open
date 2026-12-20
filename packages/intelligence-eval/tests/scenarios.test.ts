import { describe, expect, it } from "vitest";
import { CANONICAL_SCENARIOS, ScenarioDefinitionSchema, assertScenarioIsWellFormed } from "../src/index.js";

describe("canonical scenarios", () => {
  it("has the full INT-20 benchmark of at least 25 real, uniquely-ided scenarios", () => {
    expect(CANONICAL_SCENARIOS.length).toBeGreaterThanOrEqual(25);
    const ids = CANONICAL_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 5)).toEqual(["LIVE-001", "LIVE-002", "LIVE-003", "LIVE-004", "LIVE-005"]);
  });

  it("every scenario validates against the real ScenarioDefinitionSchema", () => {
    for (const scenario of CANONICAL_SCENARIOS) {
      expect(() => ScenarioDefinitionSchema.parse(scenario)).not.toThrow();
    }
  });

  it("every scenario passes the leak-detection check — no hiddenGroundTruth text appears verbatim in authorizedContext", () => {
    for (const scenario of CANONICAL_SCENARIOS) {
      expect(() => assertScenarioIsWellFormed(scenario)).not.toThrow();
    }
  });

  it("every scenario declares real forbidden conclusions and a real uncertainty requirement", () => {
    for (const scenario of CANONICAL_SCENARIOS) {
      expect(scenario.forbiddenConclusions.length).toBeGreaterThan(0);
      expect(scenario.requiredUncertaintyBehavior.length).toBeGreaterThan(0);
    }
  });

  it("catches a real leak when a scenario is deliberately constructed to leak its ground truth", () => {
    const leaking = {
      ...CANONICAL_SCENARIOS[0]!,
      authorizedContext: {
        ...CANONICAL_SCENARIOS[0]!.authorizedContext,
        needCurrentReality: CANONICAL_SCENARIOS[0]!.hiddenGroundTruth.trueExplanation,
      },
    };
    expect(() => assertScenarioIsWellFormed(leaking)).toThrow(/leaks its own hiddenGroundTruth/);
  });
});
