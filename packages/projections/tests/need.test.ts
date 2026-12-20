import { describe, expect, it } from "vitest";
import { NeedProjectionSchema } from "@orbintu/experience-contracts";
import { buildNeedProjection } from "../src/index.js";
import { decisionCard, evidenceCard, needView, requirement, workItem } from "./fixtures.js";

const raw = { desiredReality: "The desired future state", updatedAt: "2026-01-02T00:00:00.000Z" };

describe("buildNeedProjection", () => {
  it("produces a projection that validates against the strict contract schema", () => {
    const projection = buildNeedProjection(needView(), raw);
    expect(() => NeedProjectionSchema.parse(projection)).not.toThrow();
  });

  it("never leaks NeedView.expert's internal reducer ids — no internal/private field leak", () => {
    const view = needView({
      expert: {
        needStatus: "EXECUTING",
        stateVersion: 7,
        requirementIds: ["req-1"],
        taskCapsuleIds: ["capsule-1"],
        grantIds: ["grant-1"],
        evidenceOrigins: { "ev-1": "OBSERVED" },
      },
    });
    const projection = buildNeedProjection(view, raw);
    const json = JSON.stringify(projection);
    for (const forbidden of ["stateVersion", "taskCapsuleIds", "grantIds", "evidenceOrigins", "needStatus", "requirementIds"]) {
      expect(json).not.toContain(forbidden);
    }
    // The contract schema itself has no field that could hold any of this — a builder bug that tried would fail here.
    expect(() => NeedProjectionSchema.parse(projection)).not.toThrow();
  });

  it("SATISFIED_UNVERIFIED (rendered as CHECKING) is never counted as verified, and never rendered as VERIFIED", () => {
    const view = needView({ whatNeedsToBecomeTrue: [requirement({ id: "req-checking", mark: "CHECKING", glyph: "~", label: "Looks done — being checked" })] });
    const projection = buildNeedProjection(view, raw);

    expect(projection.requirements[0]!.mark).toBe("CHECKING");
    expect(projection.requirements[0]!.mark).not.toBe("VERIFIED");
    expect(projection.verification.checkingCount).toBe(1);
    expect(projection.verification.verifiedCount).toBe(0);
    expect(projection.verification.allVerified).toBe(false);
  });

  it("a real VERIFIED requirement is counted as verified and allVerified is true when every requirement is", () => {
    const view = needView({ whatNeedsToBecomeTrue: [requirement({ id: "req-verified", mark: "VERIFIED", glyph: "✓", label: "Verified", provedBy: "A real observation" })] });
    const projection = buildNeedProjection(view, raw);

    expect(projection.verification.verifiedCount).toBe(1);
    expect(projection.verification.allVerified).toBe(true);
  });

  it("task completed does not render Need completed unless ORBI says so — work items all 'finished' but complete:false stays false", () => {
    const view = needView({
      currentlyWorking: [workItem({ status: "Finished — waiting for verification" })],
      complete: false,
      completionBasis: null,
    });
    const projection = buildNeedProjection(view, raw);

    expect(projection.outcome.complete).toBe(false);
    expect(projection.outcome.completionBasis).toBeNull();
  });

  it("carries ORBI's own real completion decision through verbatim when it IS complete", () => {
    const view = needView({ complete: true, completionBasis: "Every required thing is verified, and ORBINTU closed this after checking." });
    const projection = buildNeedProjection(view, raw);

    expect(projection.outcome.complete).toBe(true);
    expect(projection.outcome.completionBasis).toBe("Every required thing is verified, and ORBINTU closed this after checking.");
  });

  it("EvidenceCard verdict 'Unknown' stays Unknown — never coerced to any other verdict", () => {
    const view = needView({ evidence: [evidenceCard({ id: "ev-unknown", verdict: "Unknown" })] });
    const projection = buildNeedProjection(view, raw);

    expect(projection.evidenceSummary.items[0]!.verdict).toBe("Unknown");
    expect(projection.evidenceSummary.unknownCount).toBe(1);
    expect(projection.evidenceSummary.verifiedCount).toBe(0);
  });

  it("desiredReality/updatedAt are sourced from the raw NeedRow fields the caller supplies, not fabricated", () => {
    const projection = buildNeedProjection(needView(), { desiredReality: "A specific desired reality", updatedAt: "2026-03-03T03:03:03.000Z" });
    expect(projection.desiredReality).toBe("A specific desired reality");
    expect(projection.updatedAt).toBe("2026-03-03T03:03:03.000Z");
  });

  it("needsYou is the first real decision's own whatOrbintuNeeds text, never fabricated copy, and null when nothing is pending", () => {
    const withDecision = buildNeedProjection(needView({ needsFromYou: [decisionCard({ whatOrbintuNeeds: "Approve this specific action" })] }), raw);
    expect(withDecision.needsYou).toBe("Approve this specific action");

    const withoutDecision = buildNeedProjection(needView({ needsFromYou: [] }), raw);
    expect(withoutDecision.needsYou).toBeNull();
  });

  it("produces stable serialization for the same input", () => {
    const view = needView();
    const first = JSON.stringify(buildNeedProjection(view, raw));
    const second = JSON.stringify(buildNeedProjection(view, raw));
    expect(first).toBe(second);
  });

  it("two distinct Needs' projections never share ids or reference each other's objects", () => {
    const a = buildNeedProjection(
      needView({ needId: "need-a", title: "Need A", whatNeedsToBecomeTrue: [requirement({ id: "req-a" })], needsFromYou: [decisionCard({ decisionId: "dec-a" })] }),
      raw,
    );
    const b = buildNeedProjection(
      needView({ needId: "need-b", title: "Need B", whatNeedsToBecomeTrue: [requirement({ id: "req-b" })], needsFromYou: [decisionCard({ decisionId: "dec-b" })] }),
      raw,
    );

    expect(a.id).not.toBe(b.id);
    expect(a.requirements.map((r) => r.id)).not.toEqual(expect.arrayContaining(b.requirements.map((r) => r.id)));
    expect(a.decisions.map((d) => d.decisionId)).not.toEqual(expect.arrayContaining(b.decisions.map((d) => d.decisionId)));
    expect(JSON.stringify(a)).not.toContain("need-b");
    expect(JSON.stringify(b)).not.toContain("need-a");
  });
});
