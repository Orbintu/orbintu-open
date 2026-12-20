import { describe, expect, it } from "vitest";
import { compileSignalResolutionPrompt } from "../src/index.js";

const REQUESTED = ["Respond with JSON."];

describe("compileSignalResolutionPrompt", () => {
  it("puts the real raw Signal text into SIGNAL, never blurred with other sections", () => {
    const compiled = compileSignalResolutionPrompt({ rawSignalText: "My car insurance renewal notice came in" }, REQUESTED);
    expect(compiled.signal).toContain("My car insurance renewal notice came in");
    expect(compiled.candidateScopes).not.toContain("My car insurance renewal notice came in");
  });

  it("renders EXPLICIT_SCOPE only when the caller declares one", () => {
    const withScope = compileSignalResolutionPrompt(
      { rawSignalText: "x", explicitScope: { kind: "NEED", ref: "need-1", label: "Renew passport" } },
      REQUESTED,
    );
    expect(withScope.explicitScope).toContain("NEED [need-1]: Renew passport");

    const withoutScope = compileSignalResolutionPrompt({ rawSignalText: "x" }, REQUESTED);
    expect(withoutScope.explicitScope).toBe("## EXPLICIT_SCOPE\n(none)");
  });

  it("renders every real candidate scope kind (Goal/Responsibility/Project/Need) in CANDIDATE_SCOPES", () => {
    const compiled = compileSignalResolutionPrompt(
      {
        rawSignalText: "x",
        existingGoals: [{ id: "g1", title: "Earn my degree" }],
        existingResponsibilities: [{ id: "r1", title: "Maintain university enrollment" }],
        existingProjects: [{ id: "p1", title: "Thesis project" }],
        existingNeeds: [{ id: "n1", title: "Renew passport" }],
      },
      REQUESTED,
    );
    expect(compiled.candidateScopes).toContain("Goal [g1]: Earn my degree");
    expect(compiled.candidateScopes).toContain("Responsibility [r1]: Maintain university enrollment");
    expect(compiled.candidateScopes).toContain("Project [p1]: Thesis project");
    expect(compiled.candidateScopes).toContain("Need [n1]: Renew passport");
  });

  it("renders CANDIDATE_SCOPES as (none) when no real candidates are supplied", () => {
    const compiled = compileSignalResolutionPrompt({ rawSignalText: "x" }, REQUESTED);
    expect(compiled.candidateScopes).toBe("## CANDIDATE_SCOPES\n(none)");
  });

  it("renders all four sections in a stable order via toPrompt()", () => {
    const compiled = compileSignalResolutionPrompt({ rawSignalText: "x" }, REQUESTED);
    const prompt = compiled.toPrompt();
    const headings = ["SIGNAL", "EXPLICIT_SCOPE", "CANDIDATE_SCOPES", "REQUESTED_OUTPUT"];
    let lastIndex = -1;
    for (const heading of headings) {
      const index = prompt.indexOf(`## ${heading}`);
      expect(index).toBeGreaterThan(lastIndex);
      lastIndex = index;
    }
  });
});
