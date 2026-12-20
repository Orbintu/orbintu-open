import { describe, expect, it } from "vitest";
import { matchSkillsToDemand, SEED_SKILLS, type SkillDeclaration } from "../src/index.js";

describe("matchSkillsToDemand", () => {
  it("matches a real seed Skill against a demand type it genuinely declares", () => {
    const matches = matchSkillsToDemand(SEED_SKILLS, "VERIFICATION");
    expect(matches.map((s) => s.name)).toContain("Evidence Verification");
  });

  it("never matches a Skill with no appliesToDemandTypes declared at all", () => {
    const undeclared: SkillDeclaration = { name: "Undeclared", description: "no coverage declared" };
    const matches = matchSkillsToDemand([undeclared], "INFORMATION");
    expect(matches).toHaveLength(0);
  });

  it("excludes a Skill whose required capability is not in availableCapabilityKinds", () => {
    const matches = matchSkillsToDemand(SEED_SKILLS, "EXECUTION", { availableCapabilityKinds: ["REASONING"] });
    expect(matches.map((s) => s.name)).not.toContain("Deploy Rollback Coordination");
  });

  it("includes a Skill whose required capabilities are all available", () => {
    const matches = matchSkillsToDemand(SEED_SKILLS, "EXECUTION", { availableCapabilityKinds: ["REPOSITORY_WRITE", "USER_AUTHORITY"] });
    expect(matches.map((s) => s.name)).toContain("Deploy Rollback Coordination");
  });

  it("does not filter by capability at all when availableCapabilityKinds is omitted", () => {
    const matches = matchSkillsToDemand(SEED_SKILLS, "EXECUTION");
    expect(matches.map((s) => s.name)).toContain("Deploy Rollback Coordination");
  });

  it("returns no matches for a demand type nothing in the catalog declares", () => {
    const skillWithNoOverlap: SkillDeclaration = { name: "x", description: "y", appliesToDemandTypes: ["KNOWLEDGE"] };
    expect(matchSkillsToDemand([skillWithNoOverlap], "AUTHORITY")).toHaveLength(0);
  });
});
