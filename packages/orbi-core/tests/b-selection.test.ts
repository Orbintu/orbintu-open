import { describe, expect, it } from "vitest";
import { selectCoverageCandidates } from "../src/index.js";
import type { CapabilityMatch } from "../src/index.js";

function match(overrides: Partial<CapabilityMatch> = {}): CapabilityMatch {
  return { kind: "CAPABILITY_MATCH", sourceKind: "SKILL", sourceRef: "skill-1", description: "Passport renewal filing", ...overrides };
}

describe("selectCoverageCandidates", () => {
  it("selects a real SKILL match into SelectedSkill, carrying its real description as rationale", () => {
    const result = selectCoverageCandidates([match()]);
    expect(result.selectedSkills).toEqual([{ kind: "SELECTED_SKILL", skillRef: "skill-1", rationale: "Passport renewal filing", confidence: undefined }]);
    expect(result.resourceLinks).toHaveLength(0);
  });

  it("selects a real RESOURCE match into ResourceLink", () => {
    const result = selectCoverageCandidates([match({ sourceKind: "RESOURCE", sourceRef: "resource-1" })]);
    expect(result.resourceLinks).toEqual([{ kind: "RESOURCE_LINK", resourceRef: "resource-1", rationale: "Passport renewal filing" }]);
  });

  it("never selects a match without a real sourceRef", () => {
    const result = selectCoverageCandidates([match({ sourceRef: undefined })]);
    expect(result.selectedSkills).toHaveLength(0);
  });

  it("does not select a HUMAN/MACHINE/SYSTEM-sourced match — those remain candidates only, not selections", () => {
    const result = selectCoverageCandidates([match({ sourceKind: "HUMAN", sourceRef: "person-1" })]);
    expect(result.selectedSkills).toHaveLength(0);
    expect(result.resourceLinks).toHaveLength(0);
  });

  it("ranks by real confidence descending, undefined confidence sorting last", () => {
    const result = selectCoverageCandidates([
      match({ sourceRef: "low", confidence: 0.3 }),
      match({ sourceRef: "unknown-confidence" }),
      match({ sourceRef: "high", confidence: 0.9 }),
    ]);
    expect(result.selectedSkills.map((s) => s.skillRef)).toEqual(["high", "low", "unknown-confidence"]);
  });

  it("excludes a match below minConfidence", () => {
    const result = selectCoverageCandidates([match({ confidence: 0.2 })], { minConfidence: 0.5 });
    expect(result.selectedSkills).toHaveLength(0);
  });

  it("enforces a real bounded ceiling on the number of selected skills", () => {
    const many = Array.from({ length: 4 }, (_, i) => match({ sourceRef: `skill-${i}`, confidence: 1 - i * 0.1 }));
    const result = selectCoverageCandidates(many, { maxSelectedSkills: 2 });
    expect(result.selectedSkills).toHaveLength(2);
    expect(result.selectedSkills.map((s) => s.skillRef)).toEqual(["skill-0", "skill-1"]);
  });

  it("never invents a selection when there are no matches at all", () => {
    const result = selectCoverageCandidates([]);
    expect(result.selectedSkills).toHaveLength(0);
    expect(result.resourceLinks).toHaveLength(0);
  });
});
