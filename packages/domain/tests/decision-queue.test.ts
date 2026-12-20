import { describe, expect, it } from "vitest";
import { DecisionQueueEntrySchema } from "../src/index.js";

function validEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    needRef: "22222222-2222-4222-8222-222222222222",
    summary: "Approve deployment to production",
    urgency: "NORMAL",
    requiresDecision: true,
    canBeBatched: true,
    status: "PENDING",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("DecisionQueueEntrySchema", () => {
  it("parses a valid entry", () => {
    expect(() => DecisionQueueEntrySchema.parse(validEntry())).not.toThrow();
  });

  it("rejects an unknown urgency", () => {
    expect(() => DecisionQueueEntrySchema.parse(validEntry({ urgency: "URGENT" }))).toThrow();
  });

  it("rejects an unknown status", () => {
    expect(() => DecisionQueueEntrySchema.parse(validEntry({ status: "IGNORED" }))).toThrow();
  });

  it(".strict() rejects an extra field", () => {
    expect(() => DecisionQueueEntrySchema.parse(validEntry({ priority: 5 }))).toThrow();
  });

  it("requiresDecision and canBeBatched are independent booleans", () => {
    const parsed = DecisionQueueEntrySchema.parse(validEntry({ requiresDecision: false, canBeBatched: false }));
    expect(parsed.requiresDecision).toBe(false);
    expect(parsed.canBeBatched).toBe(false);
  });
});
