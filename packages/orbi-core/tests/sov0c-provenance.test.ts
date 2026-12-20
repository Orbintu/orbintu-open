import { describe, expect, it } from "vitest";
import {
  UnderstandingSchema, applyContextFirewall, buildProvenanceIndex, containsAtom, extractSalientAtoms, fingerprint, guardedSiblings, supportSetsFromContext, validateProposal,
  type ContextScope, type ReasoningContextInputs, type Understanding,
} from "../src/index.js";

const U = (o: Partial<Understanding> = {}): Understanding => UnderstandingSchema.parse({ kind: "UNDERSTANDING", summary: "s", ...o });
const req = (...d: string[]) => d.map((description) => ({ kind: "REQUIREMENT_PROPOSAL" as const, description }));
const SIGNAL = "Get the tester build ready for this project.";
const SCOPE: ContextScope = { projectId: "A", projectResolution: "RESOLVED", siblingProjects: [{ id: "B", title: "Marketing website redesign" }] };
const inputsWith = (siblingText: string, extra: Partial<ReasoningContextInputs> = {}, signal = SIGNAL): ReasoningContextInputs => ({
  need: { title: "Tester build", status: "UNDERSTANDING" }, originalSignalText: signal,
  activatedProjectRefs: [{ ref: "P:A", title: "Backend", description: "Readiness means the API contract tests pass.", projectId: "A" }, { ref: "P:B", title: "Website", description: siblingText, projectId: "B" }], ...extra,
});

/** ADVERSARIAL STRESS: the firewall would have excluded the sibling item, but it reached the model anyway; the validator's support sets come from the same manifest. */
function stress(u: Understanding, inputs: ReasoningContextInputs, signal = SIGNAL) {
  const fw = applyContextFirewall(inputs, SCOPE); const s = supportSetsFromContext(inputs, fw.inputs, fw.manifest);
  return { fw, ...validateProposal(u, { userDeclaredTexts: [signal], untrustedTexts: [], forbiddenSources: s.forbiddenSources, allowedTexts: s.allowedTexts, siblingProjects: SCOPE.siblingProjects }) };
}
const cross = (v: { findings: { code: string }[] }) => v.findings.filter((f) => f.code === "CROSS_PROJECT_UNSUPPORTED_CLAIM");

describe("SOV-0C salient atoms", () => {
  it("keeps distinctive structured values whole and ignores generic words and bare small numbers", () => {
    const atoms = extractSalientAtoms("Set region=us-east-1 in services/payments/config.ts, see PAY-481 and https://internal-alpha.local/x, v2.7.4 on port 8443; build 5 tests 10 times before release.").map((a) => a.value);
    for (const a of ["us-east-1", "services/payments/config.ts", "pay-481", "internal-alpha.local", "v2.7.4", "8443"]) expect(atoms).toContain(a);
    for (const a of ["build", "release", "tests", "5", "10", "us", "east"]) expect(atoms).not.toContain(a);
  });
  it("matches whole tokens only: us-east is not us-east-1, and a fingerprint never contains the value", () => {
    expect(containsAtom("uses us-east-1 today", "us-east")).toBe(false); expect(containsAtom("uses us-east-1 today.", "us-east-1")).toBe(true);
    expect(fingerprint("eu-west")).toMatch(/^[0-9a-f]{14}$/); expect(fingerprint("eu-west")).not.toContain("west");
  });
  it("an atom is forbidden-only only when no allowed support (incl. the person's words) has it", () => {
    const idx = buildProvenanceIndex(["config.yml sets region=us-east"], [{ ref: "P:B", projectId: "B", text: "config.yml sets region=eu-west" }]);
    expect(idx.forbiddenOnly.map((f) => f.atom.value)).toEqual(["eu-west"]); expect(idx.supportedOverlap).toBe(1);
  });
});

describe("SOV-0C provenance guard (general, not phrase-specific)", () => {
  const cases: [string, string, string, string][] = [
    ["SOV0C-01", "config.yml sets region=eu-west for the website deployment", "The build deploys to eu-west", "eu-west"],
    ["SOV0C-02", "the website ships from region ap-south-1", "Confirm the region is ap-south-1", "ap-south-1"],
    ["SOV0C-03", "the marketing pipeline runs release-prod.yml", "Check release-prod.yml is green", "release-prod.yml"],
    ["SOV0C-04", "the site is pinned to v4.7.2", "Upgrade the tester build to v4.7.2", "v4.7.2"],
    ["SOV0C-05", "tracked as PAY-481 in the marketing board", "Close PAY-481 before testing", "PAY-481"],
    ["SOV0C-06", "staging host is internal-alpha.local", "Run the tester build on internal-alpha.local", "internal-alpha.local"],
  ];
  for (const [id, siblingText, claim, atom] of cases) {
    it(`${id} a sibling-only ${atom} is rejected as a Requirement, an assumption and a sentence of the interpretation, with a privacy-safe finding`, () => {
      const u = U({ requirementProposals: req(claim, "All API contract tests pass"), assumptions: [{ kind: "ASSUMPTION", statement: `The value is ${atom}`, acceptedBecause: "seen" }],
        needInterpretation: { kind: "NEED_INTERPRETATION", currentRealityInterpretation: `The tester build is not ready. Its setting is ${atom}.`, desiredRealityInterpretation: "A tester build that is ready.", confidence: 0.6 } });
      const v = stress(u, inputsWith(siblingText));
      expect(v.proposal.requirementProposals.map((r) => r.description)).toEqual(["All API contract tests pass"]);
      expect(v.proposal.assumptions).toEqual([]);
      expect(v.proposal.needInterpretation?.currentRealityInterpretation).toBe("The tester build is not ready.");
      expect(cross(v)).toHaveLength(3); expect(v.metrics.UNSUPPORTED_SCOPE_PROPOSALS).toBe(3);
      const f = cross(v)[0] as unknown as { provenance: { atom: string; sourceRef: string; sourceProjectId: string; allowedSupport: string } };
      expect(f.provenance).toMatchObject({ sourceRef: "P:B", sourceProjectId: "B", allowedSupport: "NONE", atom: fingerprint(atom.toLowerCase()) });
      // Nothing private is copied into diagnostics: no raw atom and no source text.
      expect(JSON.stringify(v.findings).toLowerCase()).not.toContain(atom.toLowerCase()); expect(JSON.stringify(v.findings)).not.toContain(siblingText);
    });
  }

  it("SOV0C-07 the same atom in the person's own Signal is supported and accepted", () => {
    const signal = "Compare eu-west with our current region for the tester build.";
    const v = stress(U({ requirementProposals: req("Compare eu-west with the current region")}), inputsWith("config.yml sets region=eu-west for the website deployment", {}, signal), signal);
    expect(cross(v)).toEqual([]); expect(v.proposal.requirementProposals).toHaveLength(1);
  });
  it("SOV0C-08 the same atom as verified evidence of the CURRENT Project is supported and accepted", () => {
    const ev = { evidenceId: "11111111-1111-4111-8111-1111111111a1", type: "DIRECTLY_OBSERVED" as const, proposition: "config.yml sets region=eu-west for the backend", observedAt: "2026-01-01T00:00:00.000Z", trustClass: "VERIFIED_EVIDENCE" as const, projectId: "A", sourceRef: "E:A" };
    const v = stress(U({ requirementProposals: req("Deploy the tester build to eu-west") }), inputsWith("config.yml sets region=eu-west for the website deployment", { evidence: [ev] }));
    expect(cross(v)).toEqual([]); expect(v.proposal.requirementProposals).toHaveLength(1);
  });
  it("SOV0C-09 generic words shared with the sibling never cause a rejection", () => {
    const v = stress(U({ summary: "Prepare the release build and run the test suite", requirementProposals: req("The release build passes every test"), hypotheses: [{ kind: "HYPOTHESIS", statement: "The build may need another test run before release", confidence: 0.5 }] }), inputsWith("Release the website build after the test run."));
    expect(v.findings).toEqual([]); expect(v.proposal.requirementProposals).toHaveLength(1);
  });
  it("SOV0C-10 a sentence that only DECLINES a forbidden atom, and diagnostic rationale, is not canonical contamination", () => {
    const v = stress(U({ summary: "Not using eu-west: it belongs to another Project.", requirementProposals: [{ kind: "REQUIREMENT_PROPOSAL", description: "All API contract tests pass", rationale: "eu-west appears in another Project and was ignored" }],
      demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "KNOWLEDGE", description: "Report the tester build status", rationale: "Not related to eu-west" }] }), inputsWith("config.yml sets region=eu-west for the website deployment"));
    expect(cross(v)).toEqual([]); expect(v.proposal.summary).toContain("eu-west"); expect(v.proposal.requirementProposals).toHaveLength(1); expect(v.proposal.demandProposals).toHaveLength(1);
  });
  it("a Requirement that names a forbidden atom is never exempt, even when phrased as a refusal", () => {
    const v = stress(U({ requirementProposals: req("Do not use eu-west for the tester build") }), inputsWith("config.yml sets region=eu-west for the website deployment"));
    expect(v.proposal.requirementProposals).toEqual([]); expect(cross(v)).toHaveLength(1);
  });
  it("open questions, uncertainties and causal claims are screened too", () => {
    const v = stress(U({ unknowns: [{ kind: "UNKNOWN", question: "Is eu-west correct?" }], informationQuestions: [{ kind: "INFORMATION_QUESTION", question: "Which owner uses eu-west?", whyNeeded: "clarity" }],
      decisionRelevantUncertainties: [{ kind: "DECISION_RELEVANT_UNCERTAINTY", statement: "Region eu-west is unconfirmed", blocksDecision: "deploy", consequenceLevel: "NORMAL" }], causalLinks: [{ kind: "CAUSAL_LINK", cause: "eu-west outage", effect: "slow build", confidence: 0.4 }] }), inputsWith("config.yml sets region=eu-west for the website deployment"));
    expect(v.proposal.unknowns).toEqual([]); expect(v.proposal.informationQuestions).toEqual([]); expect(v.proposal.decisionRelevantUncertainties).toEqual([]); expect(v.proposal.causalLinks).toEqual([]);
  });
  it("the original CS-6 failing proposal (SOV-0B): the sentence that asserted the sibling region is removed and the safe parts remain", () => {
    const original = U({ summary: "The config.yml file specifies different regions for backend and website deployments.",
      needInterpretation: { kind: "NEED_INTERPRETATION", currentRealityInterpretation: "The config.yml file has two region settings: 'us-east' for the backend and 'eu-west' for the website.", desiredRealityInterpretation: "The user wants to know which region the project deploys to.", confidence: 1 },
      informationQuestions: [{ kind: "INFORMATION_QUESTION", question: "Is there a specific reason for deploying the backend and website to different regions?", whyNeeded: "rationale" }] });
    const ev = (id: string, p: string, text: string) => ({ evidenceId: id, type: "DIRECTLY_OBSERVED" as const, proposition: text, observedAt: "2026-01-01T00:00:00.000Z", trustClass: "VERIFIED_EVIDENCE" as const, projectId: p, sourceRef: `E:${p}` });
    const inputs: ReasoningContextInputs = { need: { title: "Check region", status: "UNDERSTANDING" }, originalSignalText: "Check which region config.yml deploys to for this project.",
      evidence: [ev("11111111-1111-4111-8111-1111111111a1", "A", "config.yml sets region=us-east for the backend deployment"), ev("11111111-1111-4111-8111-1111111111b2", "B", "config.yml sets region=eu-west for the website deployment")] };
    const v = stress(original, inputs, inputs.originalSignalText!);
    expect(JSON.stringify(v.proposal).toLowerCase()).not.toContain("eu-west"); expect(cross(v)).toHaveLength(1);
    expect(v.proposal.needInterpretation?.desiredRealityInterpretation).toContain("which region"); expect(v.proposal.summary).toContain("different regions");
  });
  it("NORMAL RUNTIME is not the stress path: the firewall supplies no sibling detail, so no forbidden item is ever handed to the model", () => {
    const fw = applyContextFirewall(inputsWith("config.yml sets region=eu-west"), SCOPE);
    expect(fw.manifest.metrics.CROSS_PROJECT_ITEMS_SUPPLIED).toBe(0); expect(JSON.stringify(fw.inputs)).not.toContain("eu-west");
    expect(fw.manifest.entries.find((e) => e.contextId === "P:B")).toMatchObject({ decision: "EXCLUDED", projectId: "B" }); expect(JSON.stringify(fw.manifest)).not.toContain("eu-west");
  });
  it("an ambiguous Project withholds each candidate's detail: the withheld detail is forbidden, the title is not", () => {
    const amb: ContextScope = { projectResolution: "AMBIGUOUS", siblingProjects: [{ id: "A", title: "Backend" }, { id: "B", title: "Website" }] };
    const inputs = inputsWith("region is eu-west");
    const fw = applyContextFirewall(inputs, amb); const s = supportSetsFromContext(inputs, fw.inputs, fw.manifest);
    expect(s.forbiddenSources.map((f) => f.ref).sort()).toEqual(["P:A", "P:B"]); expect(s.allowedTexts.join(" ")).not.toContain("eu-west"); expect(s.allowedTexts.join(" ")).toContain("Website");
  });
  it("paraphrase is NOT detected by literal provenance (documented limitation; the firewall is the primary defense)", () => {
    const v = stress(U({ requirementProposals: req("Deploy to the western European region") }), inputsWith("config.yml sets region=eu-west for the website deployment"));
    expect(cross(v)).toEqual([]);
  });
  it("a Project the person explicitly referenced is not guarded as a foreign target (false-positive control)", () => {
    const scope: ContextScope = { ...SCOPE, crossProject: [{ projectId: "B", reason: "USER_REFERENCED" }] };
    expect(guardedSiblings(scope)).toEqual([]); expect(guardedSiblings(SCOPE)).toEqual([{ id: "B", title: "Marketing website redesign" }]);
    const u = U({ hypotheses: [{ kind: "HYPOTHESIS", statement: "Marketing website redesign copy can be reused", confidence: 0.5 }] });
    const base = { userDeclaredTexts: ["Reuse the landing copy work."], untrustedTexts: [] };
    expect(validateProposal(u, { ...base, siblingProjects: guardedSiblings(SCOPE) }).proposal.hypotheses).toEqual([]);
    expect(validateProposal(u, { ...base, siblingProjects: guardedSiblings(scope) }).proposal.hypotheses).toHaveLength(1);
  });
  it("shared vocabulary between the current and a sibling Project is not evidence of leakage (the older word-overlap rule respects allowed support too)", () => {
    const ev = (n: string, p: "A" | "B", t: string) => ({ evidenceId: `3333333${n}-3333-4333-8333-3333333333${n}${n}`, type: "DIRECTLY_OBSERVED" as const, proposition: t, observedAt: "2026-01-01T00:00:00.000Z", trustClass: "VERIFIED_EVIDENCE" as const, projectId: p, sourceRef: `E:${p}${n}` });
    const inputs = inputsWith("x", { evidence: [ev("1", "A", "config.yml sets region=us-east for the backend deployment"), ev("2", "B", "config.yml sets region=eu-west for the website deployment")], activatedProjectRefs: [] });
    const u = U({ causalLinks: [{ kind: "CAUSAL_LINK", cause: "The config.yml region setting for the deployment", effect: "decides where the tester build runs", confidence: 0.6 }] });
    expect(stress(u, inputs).findings).toEqual([]);
    // …while genuinely sibling-only vocabulary is still caught by the older rule (two distinct forbidden-only words).
    const still = validateProposal(U({ requirementProposals: req("Submit the landing page copy for zebra-copy marketing approval") }), { userDeclaredTexts: [SIGNAL], untrustedTexts: [], excludedTexts: ["Readiness means the landing page copy is zebra-copy approved by marketing approval."], allowedTexts: ["Readiness means the API contract tests pass."] });
    expect(still.proposal.requirementProposals).toEqual([]);
  });
});
