import { describe, expect, it } from "vitest";
import { PolicyRuleChangeSchema } from "../src/index.js";

const RULE_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: RULE_ID,
    sourceLevel: "GLOBAL_PERSONAL_PATTERN",
    category: "GENERAL",
    appliesTo: "SEND_EMAIL",
    effect: "REQUIRE_APPROVAL",
    reason: "The user prefers to review outgoing email before it sends",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function validChange(overrides: Record<string, unknown> = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    policyRuleRef: RULE_ID,
    changeType: "UPDATED",
    changedBy: USER_ID,
    changedAt: new Date().toISOString(),
    before: rule({ effect: "ALLOW" }),
    after: rule({ effect: "REQUIRE_APPROVAL" }),
    reason: "User asked to review outgoing email before send",
    stateVersion: 1,
    ...overrides,
  };
}

describe("PolicyRuleChangeSchema", () => {
  it("parses a valid UPDATED change with both before and after", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange())).not.toThrow();
  });

  it("CREATED requires no before", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ changeType: "CREATED", before: undefined }))).not.toThrow();
  });

  it("CREATED rejects a before value", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ changeType: "CREATED" }))).toThrow();
  });

  it("DEACTIVATED requires no after", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ changeType: "DEACTIVATED", after: undefined }))).not.toThrow();
  });

  it("DEACTIVATED rejects an after value", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ changeType: "DEACTIVATED" }))).toThrow();
  });

  it("UPDATED requires both before and after", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ before: undefined }))).toThrow();
    expect(() => PolicyRuleChangeSchema.parse(validChange({ after: undefined }))).toThrow();
  });

  it("requires a non-empty reason", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ reason: "" }))).toThrow();
  });

  it(".strict() rejects an extra field", () => {
    expect(() => PolicyRuleChangeSchema.parse(validChange({ extra: "nope" }))).toThrow();
  });
});
