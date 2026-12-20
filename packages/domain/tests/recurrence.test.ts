import { describe, expect, it } from "vitest";
import { RecurrenceRuleSchema, WaitConditionSchema } from "../src/index.js";

describe("RecurrenceRuleSchema", () => {
  it("parses a weekly rule with a default interval", () => {
    const rule = RecurrenceRuleSchema.parse({ frequency: "WEEKLY", dayOfWeek: 5 });
    expect(rule.interval).toBe(1);
  });

  it(".strict() rejects an extra field", () => {
    expect(() => RecurrenceRuleSchema.parse({ frequency: "DAILY", extra: "nope" })).toThrow();
  });

  it("rejects a dayOfWeek out of range", () => {
    expect(() => RecurrenceRuleSchema.parse({ frequency: "WEEKLY", dayOfWeek: 7 })).toThrow();
  });
});

describe("WaitConditionSchema — recurrenceRule (PR39)", () => {
  const base = {
    id: "11111111-1111-4111-8111-111111111111",
    needRef: "22222222-2222-4222-8222-222222222222",
    kind: "TIME" as const,
    description: "Weekly check-in",
    createdAt: new Date().toISOString(),
    wakeAt: new Date().toISOString(),
  };

  it("parses a TIME condition with a real recurrenceRule", () => {
    expect(() => WaitConditionSchema.parse({ ...base, recurrenceRule: { frequency: "WEEKLY", interval: 1, dayOfWeek: 5 } })).not.toThrow();
  });

  it("still parses without recurrenceRule — backward compatible", () => {
    expect(() => WaitConditionSchema.parse(base)).not.toThrow();
  });
});
