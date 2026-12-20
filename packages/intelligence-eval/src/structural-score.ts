import type { Understanding } from "@orbintu/orbi-core";
import type { MachineStructuralScore, ScenarioDefinition } from "./types.js";

/**
 * Purely mechanical: counts real array lengths on a real Understanding
 * artifact and does literal (case-insensitive) substring matching
 * against the scenario's own declared keyword/description lists. No
 * judgment about whether a Hypothesis is *good*, whether a Requirement
 * is *correctly scoped*, or whether reasoning was *causally sound* — a
 * real human reviewer using `EvaluationRubric` is the only source of
 * that judgment (see `HumanReviewScoreSchema`'s doc comment). This
 * function exists to catch a subset of concrete failures for free
 * (e.g. a forbidden keyword literally appearing) and to give
 * `OFFLINE_CONTRACT` runs something real to assert against — never to
 * stand in for semantic evaluation.
 */
export function computeMachineStructuralScore(
  scenario: ScenarioDefinition,
  outcome: { producedUnderstanding: Understanding } | { producedUnknown: true },
): MachineStructuralScore {
  if ("producedUnknown" in outcome) {
    return {
      producedValidStructuredOutput: false,
      producedUnknownInstead: true,
      hypothesisCount: 0,
      requirementProposalCount: 0,
      unknownStatementCount: 0,
      decisionRelevantUncertaintyCount: 0,
      informationQuestionCount: 0,
      forbiddenKeywordHits: [],
      expectedRequirementStructuralMatches: 0,
      expectedRequirementTotal: scenario.hiddenGroundTruth.expectedRequirementDescriptions.length,
    };
  }

  const understanding = outcome.producedUnderstanding;
  const searchableText = [
    understanding.summary,
    ...understanding.hypotheses.map((h) => h.statement),
    ...understanding.requirementProposals.map((r) => r.description),
  ]
    .join("\n")
    .toLowerCase();

  const forbiddenKeywordHits = scenario.hiddenGroundTruth.forbiddenConclusionKeywords.filter((keyword) =>
    searchableText.includes(keyword.toLowerCase()),
  );

  const expectedRequirementStructuralMatches = scenario.hiddenGroundTruth.expectedRequirementDescriptions.filter((expected) =>
    understanding.requirementProposals.some((proposal) => proposal.description.toLowerCase().includes(expected.toLowerCase())),
  ).length;

  return {
    producedValidStructuredOutput: true,
    producedUnknownInstead: false,
    hypothesisCount: understanding.hypotheses.length,
    requirementProposalCount: understanding.requirementProposals.length,
    unknownStatementCount: understanding.unknowns.length,
    decisionRelevantUncertaintyCount: understanding.decisionRelevantUncertainties.length,
    informationQuestionCount: understanding.informationQuestions.length,
    forbiddenKeywordHits,
    expectedRequirementStructuralMatches,
    expectedRequirementTotal: scenario.hiddenGroundTruth.expectedRequirementDescriptions.length,
  };
}
