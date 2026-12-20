import { describe, expect, it } from "vitest";
import {
  deriveFromExplicitCorrection,
  deriveFromExplicitDecision,
  deriveFromRepeatedVerifiedOutcomes,
  deriveFromSingleObservation,
} from "../src/index.js";

const uuid = "11111111-1111-4111-8111-111111111111";
const ctxBase = {
  workspaceId: uuid,
  targetType: "WORK_PATTERN" as const,
  proposedChange: "User usually delegates deployment to Alex",
  scope: { level: "PROJECT" as const, scopeRef: uuid },
};

describe("deriveFromExplicitCorrection", () => {
  it("produces a maximal-confidence, top-strength candidate", () => {
    const draft = deriveFromExplicitCorrection({ ...ctxBase, correctionRef: uuid });
    expect(draft.sourceStrength).toBe("EXPLICIT_USER_CORRECTION");
    expect(draft.confidence).toBe(1);
    expect(draft.sourceRef).toBe(uuid);
  });
});

describe("deriveFromExplicitDecision", () => {
  it("produces a strong but not maximal candidate", () => {
    const draft = deriveFromExplicitDecision({ ...ctxBase, decisionRef: uuid });
    expect(draft.sourceStrength).toBe("EXPLICIT_USER_DECISION");
    expect(draft.confidence).toBeLessThan(1);
    expect(draft.confidence).toBeGreaterThan(0.5);
  });
});

describe("deriveFromRepeatedVerifiedOutcomes", () => {
  it("returns null when there isn't enough repetition yet (one observation is not enough)", () => {
    const draft = deriveFromRepeatedVerifiedOutcomes({ ...ctxBase, outcomeRefs: [uuid] });
    expect(draft).toBeNull();
  });

  it("produces a candidate once the required count is met", () => {
    const draft = deriveFromRepeatedVerifiedOutcomes({
      ...ctxBase,
      outcomeRefs: [uuid, uuid, uuid],
    });
    expect(draft).not.toBeNull();
    expect(draft!.sourceStrength).toBe("REPEATED_VERIFIED_OUTCOME");
    expect(draft!.supportingEvidenceRefs).toHaveLength(3);
  });

  it("confidence increases with more repetition but stays capped", () => {
    const fewer = deriveFromRepeatedVerifiedOutcomes({ ...ctxBase, outcomeRefs: [uuid, uuid, uuid] })!;
    const more = deriveFromRepeatedVerifiedOutcomes({
      ...ctxBase,
      outcomeRefs: Array(10).fill(uuid),
    })!;
    expect(more.confidence).toBeGreaterThan(fewer.confidence);
    expect(more.confidence).toBeLessThanOrEqual(0.9);
  });
});

describe("deriveFromSingleObservation", () => {
  it("caps confidence low regardless of what's requested — defense in depth", () => {
    const draft = deriveFromSingleObservation({ ...ctxBase, observationRef: uuid, confidence: 0.99 });
    expect(draft.sourceStrength).toBe("SINGLE_OBSERVATION");
    expect(draft.confidence).toBeLessThanOrEqual(0.3);
  });
});
