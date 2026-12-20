import { describe, expect, it } from "vitest";
import { classifyActionRisk, isAtLeastAsRisky, type ActionRiskClassificationInput } from "../src/index.js";

function input(overrides: Partial<ActionRiskClassificationInput> = {}): ActionRiskClassificationInput {
  return {
    isWrite: true,
    hasRollbackEvidence: true,
    reversalRequiresExternalParty: false,
    externallyVisibleImmediately: false,
    ...overrides,
  };
}

describe("classifyActionRisk — read-only", () => {
  it("a non-write action is always READ_ONLY, regardless of other flags", () => {
    const result = classifyActionRisk(input({ isWrite: false, hasRollbackEvidence: false, externallyVisibleImmediately: true }));
    expect(result.level).toBe("READ_ONLY");
  });
});

describe("classifyActionRisk — reversible write", () => {
  it("a write with real rollback evidence and no external dependency is REVERSIBLE_WRITE", () => {
    const result = classifyActionRisk(input({ hasRollbackEvidence: true }));
    expect(result.level).toBe("REVERSIBLE_WRITE");
    expect(result.recoveryAvailable).toBe(true);
  });
});

describe("classifyActionRisk — difficult to reverse", () => {
  it("a write with no rollback evidence, but no external visibility/dependency either, is DIFFICULT_TO_REVERSE", () => {
    const result = classifyActionRisk(input({ hasRollbackEvidence: false }));
    expect(result.level).toBe("DIFFICULT_TO_REVERSE");
    expect(result.recoveryAvailable).toBe(false);
  });
});

describe("classifyActionRisk — irreversible", () => {
  it("externally visible immediately is IRREVERSIBLE even with real rollback evidence", () => {
    const result = classifyActionRisk(input({ hasRollbackEvidence: true, externallyVisibleImmediately: true }));
    expect(result.level).toBe("IRREVERSIBLE");
  });

  it("requiring a third party's cooperation to reverse is IRREVERSIBLE even with real rollback evidence", () => {
    const result = classifyActionRisk(input({ hasRollbackEvidence: true, reversalRequiresExternalParty: true }));
    expect(result.level).toBe("IRREVERSIBLE");
  });
});

describe("isAtLeastAsRisky", () => {
  it("orders the four levels correctly", () => {
    expect(isAtLeastAsRisky("IRREVERSIBLE", "DIFFICULT_TO_REVERSE")).toBe(true);
    expect(isAtLeastAsRisky("READ_ONLY", "REVERSIBLE_WRITE")).toBe(false);
    expect(isAtLeastAsRisky("REVERSIBLE_WRITE", "REVERSIBLE_WRITE")).toBe(true);
  });
});
