import type { CapabilityMatch, ResourceLink, SelectedSkill } from "./types.js";

/**
 * INT-07 — B Coverage Intelligence, part 1: B explicitly choosing real
 * candidates to use, rather than leaving `CoverageReport.selectedSkills`/
 * `resourceLinks` permanently empty (their state since INT-01 added the
 * vocabulary but no selection logic — every real call site has produced
 * `[]` for both until now). Deterministic ranking only — highest
 * `confidence` first, undefined confidence sorts last (mirrors
 * `@orbintu/model-gateway`'s own `selectReasoningProvider` convention),
 * ties keep the caller's original array order. No ML ranking, no
 * heuristic guess at "which Skill is probably right" beyond the real
 * confidence a `TopologyProvider` already reported.
 */
export interface CoverageSelectionOptions {
  minConfidence?: number;
  maxSelectedSkills?: number;
  maxResourceLinks?: number;
}

export interface CoverageSelectionResult {
  selectedSkills: SelectedSkill[];
  resourceLinks: ResourceLink[];
}

function byConfidenceDescending(a: CapabilityMatch, b: CapabilityMatch): number {
  if (a.confidence === undefined && b.confidence === undefined) return 0;
  if (a.confidence === undefined) return 1;
  if (b.confidence === undefined) return -1;
  return b.confidence - a.confidence;
}

/**
 * Never selects a match without a real `sourceRef` (there is nothing
 * concrete to link to without one) and never selects a `SYSTEM`/
 * `HUMAN`/`MACHINE`-sourced match here — those remain real
 * `CapabilityMatch` candidates the caller can still see in
 * `CoverageReport.matches`, but `SelectedSkill`/`ResourceLink` are
 * specifically SKILL/RESOURCE selections by their own typed shape.
 */
export function selectCoverageCandidates(matches: readonly CapabilityMatch[], options: CoverageSelectionOptions = {}): CoverageSelectionResult {
  const minConfidence = options.minConfidence ?? 0;
  const maxSelectedSkills = options.maxSelectedSkills ?? Number.POSITIVE_INFINITY;
  const maxResourceLinks = options.maxResourceLinks ?? Number.POSITIVE_INFINITY;

  const eligible = matches.filter((match) => match.sourceRef !== undefined && (match.confidence ?? 1) >= minConfidence);
  const ranked = [...eligible].sort(byConfidenceDescending);

  const selectedSkills: SelectedSkill[] = [];
  const resourceLinks: ResourceLink[] = [];

  for (const match of ranked) {
    if (match.sourceKind === "SKILL" && selectedSkills.length < maxSelectedSkills) {
      selectedSkills.push({ kind: "SELECTED_SKILL", skillRef: match.sourceRef!, rationale: match.description, confidence: match.confidence });
    } else if (match.sourceKind === "RESOURCE" && resourceLinks.length < maxResourceLinks) {
      resourceLinks.push({ kind: "RESOURCE_LINK", resourceRef: match.sourceRef!, rationale: match.description });
    }
  }

  return { selectedSkills, resourceLinks };
}
