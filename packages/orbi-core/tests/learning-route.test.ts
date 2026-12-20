import { describe, expect, it } from "vitest";
import { PERSONAL_LEARNING_DOMAINS, routeLearningDomain, validateLearningRouting } from "../src/index.js";

describe("routeLearningDomain — POR-13 domain -> targetType routing", () => {
  it("maps every named personal-operating domain to a real, distinct LearningTargetType", () => {
    const targetTypes = PERSONAL_LEARNING_DOMAINS.map(routeLearningDomain);
    expect(new Set(targetTypes).size).toBe(targetTypes.length);
  });

  it("routes PERSON to PARTICIPATION_PREFERENCE — no first-class Person entity exists yet", () => {
    expect(routeLearningDomain("PERSON")).toBe("PARTICIPATION_PREFERENCE");
  });

  it("routes FIELD/PROJECT/SKILL/RESOURCE/CAPABILITY/WORK_PATTERN/TRUTH_TOPOLOGY to their real target types", () => {
    expect(routeLearningDomain("FIELD")).toBe("FIELD_MODEL");
    expect(routeLearningDomain("PROJECT")).toBe("PROJECT_CONVENTION");
    expect(routeLearningDomain("SKILL")).toBe("SKILL_ADAPTATION");
    expect(routeLearningDomain("RESOURCE")).toBe("RESOURCE_TOPOLOGY");
    expect(routeLearningDomain("CAPABILITY")).toBe("CAPABILITY_BELIEF");
    expect(routeLearningDomain("WORK_PATTERN")).toBe("WORK_PATTERN");
    expect(routeLearningDomain("TRUTH_TOPOLOGY")).toBe("TRUTH_TOPOLOGY");
  });
});

describe("validateLearningRouting — POR-13 structural scope checks", () => {
  it("rejects PERSON learning proposed at any scope other than USER", () => {
    const result = validateLearningRouting({ domain: "PERSON", scopeLevel: "FIELD" });
    expect(result.valid).toBe(false);
  });

  it("accepts PERSON learning at USER scope", () => {
    expect(validateLearningRouting({ domain: "PERSON", scopeLevel: "USER" }).valid).toBe(true);
  });

  it("rejects FIELD learning proposed at PROJECT scope", () => {
    const result = validateLearningRouting({ domain: "FIELD", scopeLevel: "PROJECT" });
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toContain("FIELD");
  });

  it("accepts FIELD learning at FIELD scope", () => {
    expect(validateLearningRouting({ domain: "FIELD", scopeLevel: "FIELD" }).valid).toBe(true);
  });

  it("rejects PROJECT learning proposed at USER scope", () => {
    expect(validateLearningRouting({ domain: "PROJECT", scopeLevel: "USER" }).valid).toBe(false);
  });

  it("accepts PROJECT learning at PROJECT scope", () => {
    expect(validateLearningRouting({ domain: "PROJECT", scopeLevel: "PROJECT" }).valid).toBe(true);
  });

  it("has no fixed-scope rule for SKILL/RESOURCE/CAPABILITY/WORK_PATTERN/TRUTH_TOPOLOGY — any real scope level is legal", () => {
    for (const domain of ["SKILL", "RESOURCE", "CAPABILITY", "WORK_PATTERN", "TRUTH_TOPOLOGY"] as const) {
      expect(validateLearningRouting({ domain, scopeLevel: "TASK_NEED" }).valid).toBe(true);
      expect(validateLearningRouting({ domain, scopeLevel: "PROJECT" }).valid).toBe(true);
      expect(validateLearningRouting({ domain, scopeLevel: "FIELD" }).valid).toBe(true);
      expect(validateLearningRouting({ domain, scopeLevel: "USER" }).valid).toBe(true);
    }
  });
});
