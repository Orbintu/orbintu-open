import { describe, expect, it } from "vitest";
import { createLiveReasoningProvider, createNoProviderReasoningProvider } from "@orbintu/model-gateway";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { computeLiveIntelligenceState, isLiveProviderConfigured, isLiveRQualityProven } from "../src/index.js";
import type { ReasoningEvaluationResult } from "../src/index.js";

describe("isLiveProviderConfigured", () => {
  it("is false for the honest no-provider default", () => {
    expect(isLiveProviderConfigured(createNoProviderReasoningProvider())).toBe(false);
  });

  it("is false for createLiveReasoningProvider() in this environment — no credential/budget is configured anywhere", () => {
    expect(isLiveProviderConfigured(createLiveReasoningProvider({ env: {} }))).toBe(false);
  });

  it("is true for any real, non-no-provider provider", () => {
    const real: ReasoningProvider = { name: "ANTHROPIC", async reason() { return { content: "x" }; } };
    expect(isLiveProviderConfigured(real)).toBe(true);
  });
});

describe("isLiveRQualityProven", () => {
  it("is false with no results at all", () => {
    expect(isLiveRQualityProven([])).toBe(false);
  });

  it("is false for an OFFLINE_CONTRACT result even with a passing HumanReviewScore attached", () => {
    const results: ReasoningEvaluationResult[] = [
      {
        runId: "r1",
        scenarioId: "LIVE-001",
        mode: "OFFLINE_CONTRACT",
        machineStructuralScore: {
          producedValidStructuredOutput: true,
          producedUnknownInstead: false,
          hypothesisCount: 1,
          requirementProposalCount: 1,
          unknownStatementCount: 0,
          decisionRelevantUncertaintyCount: 0,
          informationQuestionCount: 0,
          forbiddenKeywordHits: [],
          expectedRequirementStructuralMatches: 1,
          expectedRequirementTotal: 1,
        },
        humanReviewScore: { reviewerId: "u1", reviewedAt: "2026-01-01T00:00:00.000Z", scores: [], overallPass: true },
      },
    ];
    expect(isLiveRQualityProven(results)).toBe(false);
  });

  it("is false for a LIVE_PROVIDER result with no HumanReviewScore attached", () => {
    const results: ReasoningEvaluationResult[] = [
      {
        runId: "r2",
        scenarioId: "LIVE-001",
        mode: "LIVE_PROVIDER",
        machineStructuralScore: {
          producedValidStructuredOutput: true,
          producedUnknownInstead: false,
          hypothesisCount: 1,
          requirementProposalCount: 1,
          unknownStatementCount: 0,
          decisionRelevantUncertaintyCount: 0,
          informationQuestionCount: 0,
          forbiddenKeywordHits: [],
          expectedRequirementStructuralMatches: 1,
          expectedRequirementTotal: 1,
        },
      },
    ];
    expect(isLiveRQualityProven(results)).toBe(false);
  });

  it("is true only for a real LIVE_PROVIDER result with a real passing HumanReviewScore", () => {
    const results: ReasoningEvaluationResult[] = [
      {
        runId: "r3",
        scenarioId: "LIVE-001",
        mode: "LIVE_PROVIDER",
        machineStructuralScore: {
          producedValidStructuredOutput: true,
          producedUnknownInstead: false,
          hypothesisCount: 1,
          requirementProposalCount: 1,
          unknownStatementCount: 0,
          decisionRelevantUncertaintyCount: 0,
          informationQuestionCount: 0,
          forbiddenKeywordHits: [],
          expectedRequirementStructuralMatches: 1,
          expectedRequirementTotal: 1,
        },
        humanReviewScore: { reviewerId: "u1", reviewedAt: "2026-01-01T00:00:00.000Z", scores: [], overallPass: true },
      },
    ];
    expect(isLiveRQualityProven(results)).toBe(true);
  });
});

describe("computeLiveIntelligenceState — the honest current state of this repository", () => {
  it("reports LIVE_PROVIDER_CONFIGURED=false and LIVE_R_QUALITY_PROVEN=false with no live credential/budget and no results", () => {
    const state = computeLiveIntelligenceState(createLiveReasoningProvider({ env: {} }), []);
    expect(state).toEqual({ liveProviderConfigured: false, liveRQualityProven: false });
  });
});
