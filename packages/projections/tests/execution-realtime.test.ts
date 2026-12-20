import { describe, expect, it } from "vitest";
import { ExecutionProjectionSchema, RealtimeExperienceEventSchema } from "@orbintu/experience-contracts";
import { buildExecutionProjection, buildRealtimeExperienceEvent, realtimeEventTypeFromProductState } from "../src/index.js";
import { trustView } from "./fixtures.js";

describe("buildExecutionProjection", () => {
  it("validates against the strict contract schema", () => {
    const projection = buildExecutionProjection(trustView({ executionSecurity: [{ id: "FILESYSTEM_ROOT_ISOLATION", label: "Filesystem containment", value: "Yes", raw: "true" }] }), []);
    expect(() => ExecutionProjectionSchema.parse(projection)).not.toThrow();
    expect(projection.guarantees[0]!.label).toBe("Filesystem containment");
    // `raw` is deliberately never carried through.
    expect(JSON.stringify(projection)).not.toContain('"raw"');
  });
});

describe("realtime event contract", () => {
  it("carries semantic state, not raw model reasoning — the schema structurally forbids a reasoning/prompt/completion field", () => {
    const event = buildRealtimeExperienceEvent("WORKING", "need-1", "ORBINTU is working on this.");
    expect(() => RealtimeExperienceEventSchema.parse(event)).not.toThrow();

    const withRawReasoning = { ...event, reasoning: "some internal chain of thought" };
    expect(() => RealtimeExperienceEventSchema.parse(withRawReasoning)).toThrow();
  });

  it("maps every real ProductState to one of the real, closed event-type values", () => {
    const states = ["RECEIVED", "UNDERSTANDING", "READY", "WORKING", "WAITING", "NEEDS_YOU", "VERIFYING", "BLOCKED", "PAUSED", "COMPLETE", "STOPPED"] as const;
    for (const state of states) {
      const type = realtimeEventTypeFromProductState(state);
      expect(() => RealtimeExperienceEventSchema.parse({ type, needId: null, at: "2026-01-01T00:00:00.000Z", summary: "s" })).not.toThrow();
    }
  });

  it("never produces LEARNING_UPDATED from a Need-state snapshot — that has no real ProductState counterpart", () => {
    const states = ["RECEIVED", "UNDERSTANDING", "READY", "WORKING", "WAITING", "NEEDS_YOU", "VERIFYING", "BLOCKED", "PAUSED", "COMPLETE", "STOPPED"] as const;
    for (const state of states) expect(realtimeEventTypeFromProductState(state)).not.toBe("LEARNING_UPDATED");
  });
});
