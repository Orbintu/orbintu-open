import { describe, expect, it } from "vitest";
import { planInformationRequirements } from "../src/index.js";
import type { InformationQuestion } from "../src/index.js";

function question(overrides: Partial<InformationQuestion> = {}): InformationQuestion {
  return { kind: "INFORMATION_QUESTION", question: "What is the cause of the login failure?", whyNeeded: "Needed to scope the fix", ...overrides };
}

describe("planInformationRequirements", () => {
  it("compiles a real question into a matching InformationRequirement", () => {
    const [requirement] = planInformationRequirements([question()]);
    expect(requirement).toMatchObject({
      kind: "INFORMATION_REQUIREMENT",
      question: "What is the cause of the login failure?",
      whyNeeded: "Needed to scope the fix",
    });
  });

  it("drops a question with an empty/whitespace-only question text", () => {
    expect(planInformationRequirements([question({ question: "   " })])).toHaveLength(0);
  });

  it("deduplicates a case-insensitive repeat question", () => {
    const result = planInformationRequirements([question(), question({ question: "what is the cause of the login failure?" })]);
    expect(result).toHaveLength(1);
  });

  it("attaches real default cost/trust/source-class ceilings when supplied", () => {
    const [requirement] = planInformationRequirements([question()], {
      defaultCostBudget: 0.5,
      defaultMinimumTrust: 0.7,
      defaultAcceptableSourceClasses: ["SYSTEM", "API"],
    });
    expect(requirement).toMatchObject({ costBudget: 0.5, minimumTrust: 0.7, acceptableSourceClasses: ["SYSTEM", "API"] });
  });

  it("enforces a real, bounded ceiling on the number of planned requirements", () => {
    const many = Array.from({ length: 15 }, (_, i) => question({ question: `question ${i}` }));
    const result = planInformationRequirements(many, { maxRequirements: 3 });
    expect(result).toHaveLength(3);
  });

  it("never invents a requirement not present in the input — zero questions in, zero requirements out", () => {
    expect(planInformationRequirements([])).toHaveLength(0);
  });
});
