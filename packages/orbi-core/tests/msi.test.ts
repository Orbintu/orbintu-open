import { describe, expect, it } from "vitest";
import { evaluateReadiness, toControlContextSignals, type InformationReport } from "../src/index.js";

function informationWith(knownEvidenceCount: number): InformationReport {
  return {
    kind: "INFORMATION_REPORT",
    summary: "x",
    knownEvidence: Array.from({ length: knownEvidenceCount }, (_, i) => ({
      evidenceId: `00000000-0000-4000-8000-00000000000${i}`,
      type: "DIRECTLY_OBSERVED" as const,
      proposition: "p",
      observedAt: new Date().toISOString(),
    })),
    gaps: [],
    unknowns: [],
  };
}

describe("evaluateReadiness — canFormWork (No unsatisfied Requirement means no new Work)", () => {
  it("is ready when Requirement status is UNSATISFIED", () => {
    const assessment = evaluateReadiness({ requirementStatus: "UNSATISFIED" });
    expect(assessment.canFormWork.ready).toBe(true);
  });

  it("is ready when Requirement status is PARTIAL", () => {
    const assessment = evaluateReadiness({ requirementStatus: "PARTIAL" });
    expect(assessment.canFormWork.ready).toBe(true);
  });

  it("is not ready when Requirement status is VERIFIED, SATISFIED_UNVERIFIED, NOT_APPLICABLE, BLOCKED, or UNKNOWN", () => {
    for (const status of ["VERIFIED", "SATISFIED_UNVERIFIED", "NOT_APPLICABLE", "BLOCKED", "UNKNOWN"] as const) {
      expect(evaluateReadiness({ requirementStatus: status }).canFormWork.ready).toBe(false);
    }
  });

  it("is not ready and says so when Requirement status is unknown to the evaluation", () => {
    const assessment = evaluateReadiness({});
    expect(assessment.canFormWork.ready).toBe(false);
    expect(assessment.canFormWork.rationale.join(" ")).toContain("unknown to this evaluation");
  });

  it("always cites the platform invariant by name", () => {
    const assessment = evaluateReadiness({ requirementStatus: "VERIFIED" });
    expect(assessment.canFormWork.rationale).toContain("No unsatisfied Requirement means no new Work");
  });
});

describe("evaluateReadiness — canVerify (Model claim is not Evidence)", () => {
  it("is ready when at least one known Evidence item exists", () => {
    const assessment = evaluateReadiness({ information: informationWith(1) });
    expect(assessment.canVerify.ready).toBe(true);
    expect(assessment.canVerify.rationale[0]).toContain("1 known Evidence item");
  });

  it("is not ready when zero known Evidence items exist", () => {
    const assessment = evaluateReadiness({ information: informationWith(0) });
    expect(assessment.canVerify.ready).toBe(false);
  });

  it("is not ready and says I has not run when information is absent entirely", () => {
    const assessment = evaluateReadiness({});
    expect(assessment.canVerify.ready).toBe(false);
    expect(assessment.canVerify.rationale.join(" ")).toContain("Information (I) has not run yet");
  });
});

describe("evaluateReadiness — canComplete (Requirement verified != Need complete)", () => {
  it("is ready only when Requirement status is exactly VERIFIED", () => {
    expect(evaluateReadiness({ requirementStatus: "VERIFIED" }).canComplete.ready).toBe(true);
  });

  it("is not ready for SATISFIED_UNVERIFIED (verified-unverified is not verified)", () => {
    expect(evaluateReadiness({ requirementStatus: "SATISFIED_UNVERIFIED" }).canComplete.ready).toBe(false);
  });

  it("always notes that VERIFIED alone still does not mean Need complete", () => {
    const assessment = evaluateReadiness({ requirementStatus: "VERIFIED" });
    expect(assessment.canComplete.rationale.join(" ")).toContain("does not mean the Need is complete");
  });

  it("cites the platform invariant by name when not ready", () => {
    const assessment = evaluateReadiness({ requirementStatus: "UNSATISFIED" });
    expect(assessment.canComplete.rationale).toContain("Requirement verified != Need complete");
  });
});

describe("evaluateReadiness — requiresHumanConfirmation (INT-15, invariant 23)", () => {
  it("requires confirmation for a CRITICAL Requirement that is otherwise ready to verify", () => {
    const assessment = evaluateReadiness({ requirementCriticality: "CRITICAL", information: informationWith(1) });
    expect(assessment.requiresHumanConfirmation?.ready).toBe(true);
    expect(assessment.requiresHumanConfirmation?.rationale.join(" ")).toContain("invariant 23");
  });

  it("requires confirmation for a HIGH-criticality Requirement that is otherwise ready to verify", () => {
    const assessment = evaluateReadiness({ requirementCriticality: "HIGH", information: informationWith(1) });
    expect(assessment.requiresHumanConfirmation?.ready).toBe(true);
  });

  it("does not require confirmation for a NORMAL-criticality Requirement, even with real Evidence present", () => {
    const assessment = evaluateReadiness({ requirementCriticality: "NORMAL", information: informationWith(1) });
    expect(assessment.requiresHumanConfirmation?.ready).toBe(false);
  });

  it("does not require confirmation for a CRITICAL Requirement that isn't ready to verify yet — nothing to confirm", () => {
    const assessment = evaluateReadiness({ requirementCriticality: "CRITICAL", information: informationWith(0) });
    expect(assessment.requiresHumanConfirmation?.ready).toBe(false);
  });

  it("defaults to not-required when requirementCriticality is omitted entirely — no pre-INT-15 caller's behavior changes", () => {
    const assessment = evaluateReadiness({ information: informationWith(1) });
    expect(assessment.requiresHumanConfirmation?.ready).toBe(false);
  });
});

describe("evaluateReadiness is a pure, deterministic function", () => {
  it("returns the same result for the same inputs", () => {
    const inputs = { requirementStatus: "SATISFIED_UNVERIFIED" as const, information: informationWith(2) };
    expect(evaluateReadiness(inputs)).toEqual(evaluateReadiness(inputs));
  });
});

describe("toControlContextSignals", () => {
  it("maps verdicts onto exactly the signal names o-control's readiness gates read", () => {
    const assessment = evaluateReadiness({ requirementStatus: "VERIFIED", information: informationWith(3) });
    expect(toControlContextSignals(assessment)).toEqual({
      hasUnsatisfiedRequirement: false,
      hasEvidence: true,
      requirementVerified: true,
    });
  });

  it("wires directly into checkReadinessGate without any translation layer", async () => {
    const { checkReadinessGate } = await import("../src/index.js");
    const assessment = evaluateReadiness({ requirementStatus: "UNSATISFIED", information: informationWith(1) });
    const signals = toControlContextSignals(assessment);

    expect(checkReadinessGate("FORM_WORK", { readinessSignals: signals }).allowed).toBe(true);
    expect(checkReadinessGate("VERIFY", { readinessSignals: signals }).allowed).toBe(true);
    expect(checkReadinessGate("COMPLETE", { readinessSignals: signals }).allowed).toBe(false);
  });
});
