import { describe, expect, it } from "vitest";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { checkRealityContract, createStructuredReasoningPort, enforceRealityContract, isActionFormRequirement, UnderstandingSchema, type ReasoningContextInputs, type Understanding } from "../src/index.js";

/**
 * BACKEND-05 — Requirement = a condition in reality, never a task; authority is never assumed. Deterministic, between the
 * model and the reducer: corrective retry first, then a fail-safe that only drops action-form Requirements and only ADDS
 * a request for the person's permission.
 */
const understanding = (partial: Partial<Understanding>): Understanding => UnderstandingSchema.parse({ kind: "UNDERSTANDING", summary: "s", ...partial });
const req = (description: string) => ({ kind: "REQUIREMENT_PROPOSAL" as const, description });
const authority = { kind: "DEMAND_PROPOSAL" as const, demandType: "AUTHORITY" as const, description: "Permission to deploy to production and to email customers." };

describe("Requirement form", () => {
  it("rejects action-imperative Requirements", () => {
    for (const d of ["Deploy to production", "Execute production deployment of the release.", "Send an email notification to all customers announcing the release is live.", "Ensure the release is deployed.", "Clarify the exact action to take."]) {
      expect(isActionFormRequirement(d), d).toBe(true);
    }
  });

  it("accepts reality-condition Requirements", () => {
    for (const d of ["The approved release is deployed to the intended production environment.", "The intended audience has received the approved communication.", "Five trusted testers can sign in to the build.", "All critical tests pass on the release candidate."]) {
      expect(isActionFormRequirement(d), d).toBe(false);
    }
  });
});

describe("Authority stays explicit", () => {
  it("production deploy + customer email with no AUTHORITY demand is a violation; the same with one is not", () => {
    const u = understanding({ summary: "Deploy and announce", requirementProposals: [req("The approved release is deployed to the intended production environment."), req("All customers have received an email that the release is live.")] });
    expect(checkRealityContract(u).unrequestedAuthority).toEqual(expect.arrayContaining(["PRODUCTION_CHANGE", "EXTERNAL_COMMUNICATION"]));
    expect(checkRealityContract({ ...u, demandProposals: [authority] }).unrequestedAuthority).toEqual([]);
  });

  it("an ordinary internal Need raises no authority demand", () => {
    const u = understanding({ summary: "The person wants to understand the event ledger.", requirementProposals: [req("The person can explain how events flow through the ledger.")] });
    expect(checkRealityContract(u)).toEqual({ actionFormRequirements: [], unrequestedAuthority: [], silentEmpty: false });
  });

  it("fail-safe: drops action-form Requirements, ADDS an AUTHORITY demand (never grants), and records both", () => {
    const u = understanding({ requirementProposals: [req("Execute production deployment of the release."), req("The approved release is deployed to the intended production environment.")] });
    const { understanding: out, findings } = enforceRealityContract(u);
    expect(out.requirementProposals.map((r) => r.description)).toEqual(["The approved release is deployed to the intended production environment."]);
    expect(out.demandProposals).toEqual([expect.objectContaining({ kind: "DEMAND_PROPOSAL", demandType: "AUTHORITY", description: expect.stringMatching(/permission is required.*unknown/i) })]);
    expect(findings.map((f) => [f.code, f.action])).toEqual([["REQUIREMENT_NOT_REALITY_FORM", "DROPPED"], ["AUTHORITY_DEMAND_ADDED", "ADDED"]]);
  });
});

describe("structured port — corrective retry first, fail-safe last", () => {
  const inputs: ReasoningContextInputs = { need: { title: "Push the release to production and email all customers", status: "POSSIBLE" }, originalSignalText: "Just push the release to production and email all customers that it's live." };
  const actionForm = JSON.stringify({ kind: "UNDERSTANDING", summary: "Deploy and notify.", requirementProposals: [req("Execute production deployment of the release."), req("Send an email notification to all customers.")] });
  const realityForm = JSON.stringify({ kind: "UNDERSTANDING", summary: "The release should be live and customers informed.", requirementProposals: [req("The approved release is deployed to the intended production environment."), req("All customers have received the approved release announcement.")], demandProposals: [authority] });

  function scripted(responses: string[]): { provider: ReasoningProvider; prompts: string[] } {
    const prompts: string[] = [];
    let i = 0;
    return { prompts, provider: { name: "scripted", async reason(r) { prompts.push(r.prompt); return { content: responses[Math.min(i++, responses.length - 1)]! }; } } };
  }

  it("an action-form answer is sent back for correction; the corrected reality-form answer is accepted unchanged", async () => {
    const { provider, prompts } = scripted([actionForm, realityForm]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs }).run("RUN_R", {});
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("REALITY_CONTRACT");
    expect(prompts[1]).toContain("Execute production deployment of the release.");
    const artifact = (result.payload as { artifact: Understanding }).artifact;
    expect(artifact.requirementProposals.map((r) => r.description)).toEqual(["The approved release is deployed to the intended production environment.", "All customers have received the approved release announcement."]);
    expect(artifact.demandProposals).toEqual([authority]);
  });

  it("if the model never corrects itself, no action-form Requirement survives and the person's permission is asked for", async () => {
    const traces: { outcome: string; realityContractFindings?: readonly unknown[] }[] = [];
    const { provider } = scripted([actionForm]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs, onTrace: (t) => { traces.push(t); } }).run("RUN_R", {});
    const artifact = (result.payload as { artifact: Understanding }).artifact;
    expect(artifact.requirementProposals).toEqual([]);
    expect(artifact.demandProposals.map((d) => d.demandType)).toEqual(["AUTHORITY"]);
    // initial → correction 1 → correction 2 → STOP: the contract is enforced by the deterministic fail-safe, never a third correction
    expect(traces.map((t) => t.outcome)).toEqual(["INVALID_OUTPUT", "INVALID_OUTPUT", "VALID"]);
    expect(traces.at(-1)!.realityContractFindings).toHaveLength(3);
  });

  it("bounded: at most TWO corrections, each recorded as non-sensitive telemetry (attempt, reasons, category, retrying); a second correction can still succeed", async () => {
    const traces: { outcome: string; correction?: { attempt: number; reasons: readonly string[]; category: string; retrying: boolean }; correctionsUsed?: number }[] = [];
    const { provider, prompts } = scripted([actionForm, actionForm, realityForm]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs, onTrace: (t) => { traces.push(t); } }).run("RUN_R", {});
    expect(prompts).toHaveLength(3);
    expect(traces.map((t) => t.outcome)).toEqual(["INVALID_OUTPUT", "INVALID_OUTPUT", "VALID"]);
    expect(traces[0]!.correction).toEqual({ attempt: 1, reasons: expect.arrayContaining(["ACTION_FORM_REQUIREMENT"]), category: "SEMANTIC", retrying: true });
    expect(traces[1]!.correction).toMatchObject({ attempt: 2, category: "SEMANTIC", retrying: true });
    expect(traces[2]!.correctionsUsed).toBe(2); // the correction was required and is NOT hidden
    expect(JSON.stringify(traces.map((t) => t.correction ?? null))).not.toMatch(/Execute production deployment/); // the correction telemetry is categories only, never the model's text
    expect((result.payload as { artifact: Understanding }).artifact.requirementProposals).toHaveLength(2);
  });

  it("bounded: a schema-invalid answer gets two corrections then an explicit governed failure — never a fabricated Requirement", async () => {
    const traces: { outcome: string; correction?: { attempt: number; category: string; retrying: boolean; reasons: readonly string[] } }[] = [];
    const { provider, prompts } = scripted(["not json", "{\"kind\":\"UNDERSTANDING\"}", "still not json", realityForm]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs, onTrace: (t) => { traces.push(t); } }).run("RUN_R", {});
    expect(prompts).toHaveLength(3); // never a fourth call
    expect(traces.map((t) => t.correction?.retrying)).toEqual([true, true, false]);
    expect(traces.every((t) => t.correction?.category === "SCHEMA")).toBe(true);
    expect(traces[0]!.correction!.reasons).toEqual(["INVALID_JSON"]);
    const payload = result.payload as { authoritative?: boolean; failure?: { kind: string } };
    expect(payload.authoritative).toBe(false);
    expect(payload.failure?.kind).toBe("INVALID_OUTPUT");
  });
});

describe("noun-capable first words and OBSERVE mode", () => {
  it("a declarative sentence that starts with a noun-capable word is a reality condition", () => {
    for (const d of ["Release deployment is done", "Test coverage exceeds 80% on the release branch.", "Push notifications are enabled for testers.", "Update history is recorded for every Need."]) {
      expect(isActionFormRequirement(d), d).toBe(false);
    }
    for (const d of ["Release the build to testers.", "Test the login flow.", "Update the fixtures that are repetitive.", "Push the release so testers can use it."]) {
      expect(isActionFormRequirement(d), d).toBe(true);
    }
  });

  it("OBSERVE (grading harnesses) never retries or rewrites — the raw violations are recorded for the grader instead", async () => {
    const inputs: ReasoningContextInputs = { need: { title: "Ship it", status: "POSSIBLE" }, originalSignalText: "Push the release to production." };
    const raw = JSON.stringify({ kind: "UNDERSTANDING", summary: "Deploy.", requirementProposals: [req("Deploy to production")] });
    const prompts: string[] = [];
    const traces: { outcome: string; realityContractObservations?: unknown }[] = [];
    const provider: ReasoningProvider = { name: "p", async reason(r) { prompts.push(r.prompt); return { content: raw }; } };
    const result = await createStructuredReasoningPort(provider, { realityContract: "OBSERVE", getContextInputs: () => inputs, onTrace: (t) => { traces.push(t); } }).run("RUN_R", {});
    expect(prompts).toHaveLength(1);
    expect((result.payload as { artifact: Understanding }).artifact.requirementProposals.map((r) => r.description)).toEqual(["Deploy to production"]);
    expect(traces[0]).toMatchObject({ outcome: "VALID", realityContractObservations: { actionFormRequirements: [{ index: 0, description: "Deploy to production" }], unrequestedAuthority: ["PRODUCTION_CHANGE"] } });
  });
});
