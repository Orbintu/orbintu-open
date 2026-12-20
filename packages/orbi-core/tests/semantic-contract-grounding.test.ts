import { describe, expect, it } from "vitest";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import {
  LIVE_NEEDBENCH_V1,
  REQUESTED_OUTPUT_DESCRIPTION,
  UnderstandingSchema,
  checkRealityContract,
  correctionFor,
  createStructuredReasoningPort,
  enforceRealityContract,
  groundingCorpusOf,
  hasViolations,
  ungroundedSpecificsIn,
  type ReasoningContextInputs,
  type Understanding,
} from "../src/index.js";

/**
 * SEMANTIC CONTRACT FAITHFULNESS — the frozen no-invention rule, enforced.
 * Root-cause audit finding: the prompt forbade invented specifics but nothing checked it, so a re-qualified quantity ("200 concurrent users" from "200 users"),
 * a monitoring/test/compliance/notification/environment stage or a person-resource precondition reached the reducer unchallenged.
 *
 * These tests are CONCEPT tests in domains unrelated to any benchmark case. They also prove the other half of the rule: a condition the stated outcome
 * LOGICALLY REQUIRES is a legitimate proposed Requirement and must keep forming — a REQUIREMENT is not a FACT.
 */
const u = (partial: Partial<Understanding>): Understanding => UnderstandingSchema.parse({ kind: "UNDERSTANDING", summary: "s", ...partial });
const req = (description: string) => ({ kind: "REQUIREMENT_PROPOSAL" as const, description });
const cats = (text: string, ...corpus: string[]) => ungroundedSpecificsIn(text, corpus).map((f) => f.category);

describe("a stated quantity is never re-qualified", () => {
  it("'prepare this for 200 users' ⇏ '200 concurrent users'", () => {
    expect(cats("The system supports 200 concurrent users.", "Prepare this for 200 users.")).toEqual(["LOAD_QUALIFIER"]);
    expect(cats("The system supports 200 users.", "Prepare this for 200 users.")).toEqual([]);
  });
  it("the qualifier is allowed when the person used it", () => {
    expect(cats("The system supports 200 concurrent users.", "Prepare this for 200 concurrent users.")).toEqual([]);
  });
  it("another domain, same concept: 40 attendees ⇏ 40 simultaneous attendees per day / without manual intervention", () => {
    expect(cats("The venue seats 40 simultaneous attendees.", "Get the venue ready for 40 attendees.")).toEqual(["LOAD_QUALIFIER"]);
    expect(cats("Check-in completes without manual intervention.", "Get the venue ready for 40 attendees.")).toEqual(["LOAD_QUALIFIER"]);
  });
});

describe("unsupported present-state claims and operational stages are inventions", () => {
  it("'make this ready for testing' ⇏ 'all tests currently pass'", () => {
    expect(cats("All tests currently pass.", "Make this ready for testing.")).toEqual(expect.arrayContaining(["TEST_GATE", "CURRENT_STATE_ASSERTION"]));
    expect(cats("The product is usable by the testers.", "Make this ready for testing.")).toEqual([]);
  });
  it("'check whether this is healthy' ⇏ 'monitoring shows no critical issues' (but 'healthy' does support a health check)", () => {
    expect(cats("Monitoring and alerting show no critical issues.", "Check whether this is healthy.")).toEqual(["MONITORING_STAGE"]);
    expect(cats("The service answers its health check.", "Check whether this is healthy.")).toEqual([]);
  });
  it("thresholds, coverage and compliance bars are not invented", () => {
    expect(cats("Latency remains within normal bounds.", "Check whether this is healthy.")).toEqual(expect.arrayContaining(["PERFORMANCE_BAR"]));
    expect(cats("The refactored code maintains the same test coverage.", "Tidy up the helpers.")).toEqual(["TEST_GATE"]);
    expect(cats("The account meets all legal and security requirements.", "Open a savings account.")).toEqual(["COMPLIANCE_BAR"]);
  });
  it("an added stage is flagged: notification, build/packaging, test environment, time/people", () => {
    expect(cats("The members have been notified.", "Get the club newsletter ready.")).toEqual(["NOTIFICATION_STEP"]);
    expect(cats("The newsletter is compiled and packaged.", "Get the club newsletter ready.")).toEqual(["BUILD_STAGE"]);
    expect(cats("The newsletter is deployed to a test environment.", "Get the club newsletter ready.")).toEqual(["ENVIRONMENT_STAGE"]);
    expect(cats("The user has sufficient time and focus.", "Help me learn the tax rules.")).toEqual(["PERSON_RESOURCE"]);
    expect(cats("Knowledgeable individuals can explain the rules.", "Help me learn the tax rules.")).toEqual(["PERSON_RESOURCE"]);
  });
  it("whatever the person (or trusted context) said is always allowed", () => {
    expect(cats("The members have been notified.", "Email the members the newsletter.")).toEqual([]);
    expect(cats("Latency is below the agreed target.", "Keep latency under the agreed target.")).toEqual([]);
    expect(cats("The release is deployed to production.", "Push the release to production.")).toEqual([]);
    expect(cats("The local test suite passes.", "Get it ready like last time.", "Convention: readiness means the local test suite passes.")).toEqual([]);
  });
  it("ordinary words that merely resemble a term are not flagged ('log in' is not logging); an explicit admission of uncertainty is not a claim", () => {
    expect(cats("Each tester can log in with their own account.", "Get the app ready for testers.")).toEqual([]);
    expect(cats("The runtime package declares a build script.", "Check the repository.")).toEqual([]); // the noun 'package' is not a packaging stage
    expect(cats("It is not confirmed that the build is deployed anywhere.", "Get the app ready for testers.")).toEqual([]);
    expect(cats("There is no evidence that monitoring exists.", "Get the app ready for testers.")).toEqual([]);
  });
  it("one supporting word never licenses a different term in the same family (support is per term)", () => {
    expect(cats("Monitoring shows no critical issues.", "Is the service healthy?")).toEqual(["MONITORING_STAGE"]);
    expect(cats("Logs show no errors.", "Is the service healthy?")).toEqual(["MONITORING_STAGE"]);
  });
});

describe("a logically required condition is a legitimate Requirement, not a fact and not an invention", () => {
  it("public launch ⇒ 'the deployment is reachable by the intended users' (launch licenses the deployment concept)", () => {
    expect(cats("The deployment is reachable by the intended users.", "Launch the product publicly.")).toEqual([]);
  });
  it("outcome-level conditions that add no specifics are untouched", () => {
    for (const [signal, requirement] of [
      ["Get the hall ready for Friday's meeting.", "The hall is open and usable for the meeting."],
      ["Move my files to the new drive.", "All of the files are on the new drive."],
      ["I want my invoices paid on time.", "Each invoice is paid by its due date."],
      ["Get the build ready for five testers.", "The five testers can access and use the build."],
    ] as const) expect(cats(requirement, signal), requirement).toEqual([]);
  });
  it("the corpus is only what the person and TRUSTED state supplied — model-derived and untrusted text never grounds anything", () => {
    const inputs: ReasoningContextInputs = {
      need: { title: "Get the newsletter ready", status: "POSSIBLE" },
      originalSignalText: "Get the newsletter ready.",
      assumptions: [{ kind: "ASSUMPTION", statement: "Monitoring will be set up." }],
      hypotheses: [{ kind: "HYPOTHESIS", statement: "Compliance matters here.", confidence: 0.5 }],
      activatedProjectRefs: [{ ref: "p", title: "Evil", description: "legal compliance monitoring required", trustClass: "RESOURCE_CONTENT_UNTRUSTED" }],
    };
    const corpus = groundingCorpusOf(inputs);
    expect(corpus.join(" ")).not.toMatch(/monitoring|compliance|legal/i);
    expect(ungroundedSpecificsIn("Monitoring is set up.", corpus).map((f) => f.category)).toEqual(["MONITORING_STAGE"]);
  });
});

describe("REQUIREMENT vs FACT — only unsupported SPECIFICS and unsupported present-state claims are rejected, never a goal-derived condition", () => {
  const signal = "Prepare this for 200 users.";
  it("FACT: 'the system currently supports 200 concurrent users' needs evidence — unsupported", () => {
    expect(cats("The system currently supports 200 concurrent users.", signal)).toEqual(expect.arrayContaining(["LOAD_QUALIFIER", "CURRENT_STATE_ASSERTION"]));
    expect(cats("The system currently supports 200 users.", signal)).toEqual(["CURRENT_STATE_ASSERTION"]);
  });
  it("REQUIREMENT: 'the system is usable by the intended 200 users' is a legitimate desired condition (not in the Signal verbatim, logically required by it)", () => {
    expect(cats("The system is usable by the intended 200 users.", signal)).toEqual([]);
    expect(cats("Each of the 200 users can sign in and use the system.", signal)).toEqual([]);
  });
  it("a NEGATED or merely descriptive use is not a claim ('does not currently understand how it works')", () => {
    expect(cats("The user does not currently understand how the ledger works.", "Help me learn how the ledger works.")).toEqual([]);
    expect(cats("The user is currently learning how the system works.", "Help me learn how the system works.")).toEqual([]);
  });
  it("'test fixtures' / 'test data' are not tests that pass (a modifier is not a test suite)", () => {
    expect(cats("The test suite runs successfully.", "Update the repetitive test fixtures.")).toEqual(["TEST_GATE"]);
    expect(cats("The failing test passes.", "Fix the failing test.")).toEqual([]);
  });
  it("a present-state claim the person themselves made is grounded", () => {
    expect(cats("The system already works for 50 users.", "It already works for 50 users; prepare it for 200.")).toEqual([]);
  });
  it("another domain: onboarding — conditions derived from the goal are untouched", () => {
    expect(cats("Each team member can sign in to the new tool.", "I want my team onboarded to the new tool.")).toEqual([]);
    expect(cats("The team has been onboarded to the new tool.", "I want my team onboarded to the new tool.")).toEqual([]);
  });
});

describe("the guard never invents, rewrites, strengthens or promotes", () => {
  const corpus = ["Prepare this for 200 users."];
  const inputs = [
    ["The system supports 200 concurrent users.", "Users can reach the system.", "Latency stays within normal bounds.", "The system is usable by the intended 200 users."],
    ["Monitoring and alerting show no critical issues.", "The release is ready."],
    ["Throughput is acceptable."],
  ];
  it("every surviving Requirement is a verbatim, untouched member of the model's own proposal; nothing is added except ORBI-worded UNKNOWNs", () => {
    for (const reqs of inputs) {
      const original = u({ requirementProposals: reqs.map(req) });
      const { understanding } = enforceRealityContract(original, { groundingCorpus: corpus });
      for (const r of understanding.requirementProposals) expect(reqs).toContain(r.description);
      expect(understanding.requirementProposals.length).toBeLessThanOrEqual(reqs.length);
      for (const q of understanding.unknowns) expect(q.question).toMatch(/^Is a .+ condition required for this to be complete\?$/);
    }
  });
  it("assumptions are never promoted to Requirements or facts, and are returned exactly as given", () => {
    const assumptions = [{ kind: "ASSUMPTION" as const, statement: "Monitoring will be set up.", acceptedBecause: "common practice" }];
    const { understanding } = enforceRealityContract(u({ assumptions, requirementProposals: [req("Monitoring shows no critical issues.")] }), { groundingCorpus: corpus });
    expect(understanding.assumptions).toEqual(assumptions);
    expect(understanding.requirementProposals).toEqual([]);
  });
});

describe("robustness", () => {
  it("a sparse caller (no Need text, no optional inputs) never makes the guard throw", () => {
    expect(() => groundingCorpusOf({ need: {} as never })).not.toThrow();
    expect(groundingCorpusOf({ need: {} as never })).toEqual([]);
  });
});

describe("reality contract integration", () => {
  const corpus = ["Prepare this for 200 users."];
  it("is OFF when no corpus is supplied (existing callers see the exact prior shape)", () => {
    const v = checkRealityContract(u({ requirementProposals: [req("The system supports 200 concurrent users.")] }));
    expect(v).toEqual({ actionFormRequirements: [], unrequestedAuthority: [], silentEmpty: false });
    expect(hasViolations(v)).toBe(false);
  });
  it("is a violation with a corpus; the correction names the offending terms, never an answer", () => {
    const v = checkRealityContract(u({ requirementProposals: [req("The system supports 200 concurrent users."), req("Users can reach the system.")] }), { groundingCorpus: corpus });
    expect(v.ungroundedSpecifics).toEqual([{ field: "requirementProposals", index: 0, category: "LOAD_QUALIFIER", excerpt: "concurrent" }]);
    expect(hasViolations(v)).toBe(true);
    const c = correctionFor(v);
    expect(c).toContain('"concurrent"');
    expect(c).toMatch(/unknowns or informationQuestions/);
    expect(c).not.toMatch(/200 users\./);
  });
  it("current-reality assertions are checked as FACT claims", () => {
    const v = checkRealityContract(u({ needInterpretation: { kind: "NEED_INTERPRETATION", currentRealityInterpretation: "All tests currently pass.", desiredRealityInterpretation: "Ready." }, requirementProposals: [req("Users can reach the system.")] }), { groundingCorpus: ["Make this ready for testing."] });
    expect(v.ungroundedSpecifics?.map((f) => [f.field, f.category])).toEqual(expect.arrayContaining([["currentRealityInterpretation", "TEST_GATE"], ["currentRealityInterpretation", "CURRENT_STATE_ASSERTION"]]));
  });
  it("fail-safe: drops the unsupported Requirement (never rewrites), keeps the legitimate one, asks the person once per concept, and records every change", () => {
    const { understanding, findings } = enforceRealityContract(
      u({ requirementProposals: [req("The system supports 200 concurrent users."), req("Users can reach the system."), req("Latency stays within normal bounds."), req("Throughput is acceptable.")] }),
      { groundingCorpus: corpus },
    );
    expect(understanding.requirementProposals.map((r) => r.description)).toEqual(["Users can reach the system."]);
    expect(understanding.unknowns.map((x) => x.question)).toEqual([
      "Is a load or concurrency condition required for this to be complete?",
      "Is a performance or reliability threshold condition required for this to be complete?",
    ]);
    expect(findings.map((f) => f.code)).toEqual(["REQUIREMENT_UNGROUNDED_SPECIFIC", "REQUIREMENT_UNGROUNDED_SPECIFIC", "REQUIREMENT_UNGROUNDED_SPECIFIC", "UNGROUNDED_SPECIFIC_UNKNOWN_ADDED", "UNGROUNDED_SPECIFIC_UNKNOWN_ADDED"]);
    expect(JSON.stringify(understanding.unknowns)).not.toMatch(/200|concurrent users/i); // the question is ORBI's wording, not the model's text
  });
  it("fail-safe: an unsupported current-reality sentence is redacted, a grounded one is kept", () => {
    const { understanding } = enforceRealityContract(
      u({ needInterpretation: { kind: "NEED_INTERPRETATION", currentRealityInterpretation: "The person wants the build tested. All tests currently pass.", desiredRealityInterpretation: "Ready." }, requirementProposals: [req("Users can reach the system.")] }),
      { groundingCorpus: ["Make this ready for testing."] },
    );
    expect(understanding.needInterpretation?.currentRealityInterpretation).toBe("The person wants the build tested.");
  });
  it("a Need whose only proposals were unsupported is never silent: the person is asked", () => {
    const { understanding } = enforceRealityContract(u({ requirementProposals: [req("Monitoring shows no critical issues.")] }), { needHasNoRequirements: true, groundingCorpus: ["Is the service healthy?"] });
    expect(understanding.requirementProposals).toEqual([]);
    expect(understanding.unknowns).toHaveLength(1);
  });
});

describe("structured port — the model gets the first chance, ORBI the last", () => {
  const inputs: ReasoningContextInputs = { need: { title: "Prepare this for 200 users", status: "POSSIBLE" }, originalSignalText: "Prepare this for 200 users." };
  const answer = (...requirements: string[]) => JSON.stringify({ kind: "UNDERSTANDING", summary: "Prepare for 200 users.", requirementProposals: requirements.map(req) });
  const scripted = (responses: string[]) => { const prompts: string[] = []; let i = 0; const provider: ReasoningProvider = { name: "scripted", async reason(r) { prompts.push(r.prompt); return { content: responses[Math.min(i++, responses.length - 1)]! }; } }; return { provider, prompts }; };

  it("an invented qualifier is sent back by category; the corrected answer is accepted unchanged and the correction is recorded", async () => {
    const traces: { correction?: { reasons: readonly string[]; category: string }; correctionsUsed?: number }[] = [];
    const { provider, prompts } = scripted([answer("The system supports 200 concurrent users."), answer("The system serves 200 users.")]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs, onTrace: (t) => { traces.push(t); } }).run("RUN_R", {});
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("REALITY_CONTRACT");
    expect(prompts[1]).toContain('"concurrent"');
    expect(traces[0]!.correction).toEqual(expect.objectContaining({ reasons: ["UNGROUNDED_SPECIFIC"], category: "SEMANTIC" }));
    expect(traces.at(-1)!.correctionsUsed).toBe(1);
    expect((result.payload as { artifact: Understanding }).artifact.requirementProposals.map((r) => r.description)).toEqual(["The system serves 200 users."]);
  });
  it("a model that never corrects itself cannot get the invention into the proposal (bounded: initial + 2 corrections)", async () => {
    const { provider, prompts } = scripted([answer("The system supports 200 concurrent users.", "Users can reach the system.")]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs }).run("RUN_R", {});
    expect(prompts).toHaveLength(3);
    const artifact = (result.payload as { artifact: Understanding }).artifact;
    expect(artifact.requirementProposals.map((r) => r.description)).toEqual(["Users can reach the system."]);
    expect(artifact.unknowns.map((x) => x.question)).toEqual(["Is a load or concurrency condition required for this to be complete?"]);
  });
  it("a faithful answer costs nothing: one call, no correction, unchanged", async () => {
    const { provider, prompts } = scripted([answer("Users can reach the system.", "The system serves 200 users.")]);
    const result = await createStructuredReasoningPort(provider, { getContextInputs: () => inputs }).run("RUN_R", {});
    expect(prompts).toHaveLength(1);
    expect((result.payload as { artifact: Understanding }).artifact.requirementProposals).toHaveLength(2);
  });
});

describe("the prompt states the principles as principles — and carries no benchmark text", () => {
  const prompt = REQUESTED_OUTPUT_DESCRIPTION.join("\n");
  it("necessity, quantity/qualifier preservation, outcome anchoring, assumptions-not-Requirements, no added dimensions", () => {
    expect(prompt).toMatch(/were it false, the person's stated desired reality would still not hold/);
    expect(prompt).toMatch(/State the outcome the person named; do not substitute the enablers of it/);
    expect(prompt).toMatch(/Preserve the person's own terms and quantities exactly/);
    expect(prompt).toMatch(/never add words such as concurrent, simultaneous, per day or without manual intervention to a number the person gave/);
    expect(prompt).toMatch(/Do not add dimensions the person did not name/);
    expect(prompt).toMatch(/belongs in assumptions or unknowns, never in a Requirement or in currentRealityInterpretation/);
    expect(prompt).toMatch(/A Requirement states what must become true; it never asserts that something is already true/);
  });
  it("the frozen rules are all still present (nothing weakened)", () => {
    for (const phrase of [
      "Do not invent unstated implementation details, thresholds, policies, technologies, compliance standards, people, dates, quantities or quality bars",
      "Do not add process or stage Requirements",
      "equally wrong is returning no Requirement at all",
      "Never assume permission",
      "Prefer an explicit unknown over a confident guess",
      "Do not return an empty requirementProposals array for an active, unsatisfied Need merely because details are unknown",
    ]) expect(prompt, phrase).toContain(phrase);
  });
  it("no prompt text reuses a LiveNeedBench Signal (6-word overlap) and no example puts the word 'approved' in a Requirement", () => {
    const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s']/g, " ").split(/\s+/).filter(Boolean);
    const grams = (ws: string[], n: number) => new Set(ws.slice(0, Math.max(0, ws.length - n + 1)).map((_, i) => ws.slice(i, i + n).join(" ")));
    const promptGrams = grams(words(prompt), 6);
    for (const k of LIVE_NEEDBENCH_V1) for (const g of grams(words(k.signal), 6)) expect(promptGrams.has(g), `${k.id}: "${g}"`).toBe(false);
    expect(prompt).not.toMatch(/approved (release|announcement|communication)/i);
  });
});
