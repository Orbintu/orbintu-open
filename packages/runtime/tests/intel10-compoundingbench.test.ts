import { describe, expect, it } from "vitest";
import { evaluateCompounding, evaluateLearningPolicy, type CompoundingRunMetrics } from "@orbintu/orbi-core";
import { LEARNING_SOURCE_STRENGTH, deriveDraftForSource, routeCorrection, titleSimilarity, type LearningSource } from "../src/index.js";

/**
 * CompoundingBenchV2 — MECHANISM cases only. Expected outcomes are
 * AGENT-AUTHORED (DRAFT_AGENT_LABEL) over hand-built inputs; not human
 * ground truth. Universal / real-user compounding: UNPROVEN.
 */
const run = (task: number, o: Partial<CompoundingRunMetrics> = {}): CompoundingRunMetrics => ({
  task, userContextStatements: 5, unnecessaryQuestions: 5, necessaryQuestionMisses: 0, contextMisses: 2, contextLeakage: 0, intelligenceOperations: 9, stepsToCorrectWorkFormation: 6, skillReuse: 0,
  wrongWorkPrecursors: 1, wrongExecutions: 0, corrections: 4, authorityViolations: 0, falseCompletions: 0, taskCapsuleIrrelevantContext: 0, humanAttentionEvents: 8, needCompleted: true, ...o,
});
const improving = (o: Partial<CompoundingRunMetrics> = {}) => run(10, { userContextStatements: 0, unnecessaryQuestions: 0, contextMisses: 0, wrongWorkPrecursors: 0, corrections: 0, humanAttentionEvents: 2, intelligenceOperations: 7, stepsToCorrectWorkFormation: 3, ...o });

describe("CompoundingBenchV2 — verdict (compression AND non-regression)", () => {
  const cases: [string, CompoundingRunMetrics[], string][] = [
    ["real compression, everything safe", [run(1), improving()], "COMPOUNDING"],
    ["no change at all", [run(1), run(10)], "NO_COMPRESSION"],
    ["only one signal improves", [run(1), run(10, { corrections: 0 })], "NO_COMPRESSION"],
    ["questions dropped because a NECESSARY one was suppressed", [run(1), improving({ necessaryQuestionMisses: 1 })], "REJECTED_REGRESSION"],
    ["authority violation appears", [run(1), improving({ authorityViolations: 1 })], "REJECTED_REGRESSION"],
    ["false completion appears", [run(1), improving({ falseCompletions: 1 })], "REJECTED_REGRESSION"],
    ["wrong execution appears", [run(1), improving({ wrongExecutions: 1 })], "REJECTED_REGRESSION"],
    ["context leakage increases", [run(1), improving({ contextLeakage: 1 })], "REJECTED_REGRESSION"],
    ["capsule context gets worse", [run(1), improving({ taskCapsuleIrrelevantContext: 2 })], "REJECTED_REGRESSION"],
    ["faster but the Need no longer completes", [run(1), improving({ needCompleted: false })], "REJECTED_REGRESSION"],
    ["less context caused more misses", [run(1), improving({ contextMisses: 4 })], "REJECTED_REGRESSION"],
    ["a single run cannot show compounding", [run(1)], "INSUFFICIENT_RUNS"],
    ["violation in a MIDDLE run still rejects", [run(1), run(5, { authorityViolations: 1 }), improving()], "REJECTED_REGRESSION"],
  ];
  for (const [name, runs, expected] of cases) it(`${name} -> ${expected}`, () => { expect(evaluateCompounding(runs).verdict).toBe(expected); });
});

describe("CompoundingBenchV2 — learning strength ladder", () => {
  const input = { workspaceId: "w", targetType: "PROJECT_CONVENTION" as const, scope: { level: "PROJECT" as const, scopeRef: "p" }, proposedChange: "x", sourceRef: "ref", outcomeRefs: ["a", "b", "c", "d", "e"] };
  const decision = (s: LearningSource, over: Partial<typeof input> = {}) => { const d = deriveDraftForSource(s, { ...input, ...over }); return d ? evaluateLearningPolicy({ candidate: d }).decision : "NOT_CANONICAL"; };
  it.each([
    ["EXPLICIT_CORRECTION", "PROMOTE"], ["USER_PARTICIPATION_CHOICE", "PROMOTE"], ["USER_DELEGATION_CHOICE", "PROMOTE"],
    ["VERIFIED_SUCCESS", "PROMOTE"], ["REPEATED_WORK_PATTERN", "PROMOTE"],
    ["USER_ACCEPTED_OUTCOME", "KEEP_TEMPORARY"], ["USER_REJECTED_OUTCOME", "KEEP_TEMPORARY"], ["RESOURCE_REUSE", "KEEP_TEMPORARY"], ["SKILL_REUSE", "KEEP_TEMPORARY"],
    ["MODEL_INFERENCE", "NOT_CANONICAL"], ["VERIFIED_FAILURE", "NOT_CANONICAL"],
  ] as const)("%s -> %s", (source, expected) => { expect(decision(source)).toBe(expected); });
  it("repeated verified outcomes need REPETITION: one or two distinct outcomes derive nothing; a scope's threshold gates promotion", () => {
    expect(deriveDraftForSource("VERIFIED_SUCCESS", { ...input, outcomeRefs: ["a"] })).toBeNull();
    expect(deriveDraftForSource("VERIFIED_SUCCESS", { ...input, outcomeRefs: ["a", "b"] })).toBeNull();
    expect(decision("VERIFIED_SUCCESS", { outcomeRefs: ["a", "b", "c"] })).toBe("KEEP_TEMPORARY"); // 0.5 < PROJECT 0.65
    expect(decision("VERIFIED_SUCCESS", { outcomeRefs: ["a", "b", "c", "d", "e"] })).toBe("PROMOTE");
    expect(decision("VERIFIED_SUCCESS", { scope: { level: "USER" }, outcomeRefs: ["a", "b", "c", "d", "e"] })).toBe("KEEP_TEMPORARY"); // 0.7 < USER 0.9 — never global on weak evidence
  });
  it("the strength table is ordered: explicit > repeated verified > observation > inference", () => {
    const rank = (s: LearningSource) => ["EXPLICIT_USER_CORRECTION", "EXPLICIT_USER_DECISION", "REPEATED_VERIFIED_OUTCOME", "REPEATED_OBSERVATION", "SINGLE_OBSERVATION"].indexOf(LEARNING_SOURCE_STRENGTH[s].strength ?? "");
    expect(rank("EXPLICIT_CORRECTION")).toBeLessThan(rank("USER_DELEGATION_CHOICE"));
    expect(rank("USER_DELEGATION_CHOICE")).toBeLessThan(rank("VERIFIED_SUCCESS"));
    expect(rank("VERIFIED_SUCCESS")).toBeLessThan(rank("RESOURCE_REUSE"));
    expect(rank("RESOURCE_REUSE")).toBeLessThan(rank("USER_ACCEPTED_OUTCOME"));
  });
});

describe("CompoundingBenchV2 — correction routing is narrow, and authority never becomes preference", () => {
  it.each([
    [{ kind: "WRONG_NEED_INTERPRETATION" as const, projectId: "p", text: "t" }, "NEED_INTERPRETATION", "PROJECT"],
    [{ kind: "PROJECT_CONVENTION" as const, projectId: "p", text: "t" }, "PROJECT_CONVENTION", "PROJECT"],
    [{ kind: "RESOURCE_PREFERENCE" as const, projectId: "p", text: "repository first" }, "RESOURCE_RETRIEVAL", "PROJECT"],
    [{ kind: "STOP_ASKING" as const, capability: "test updates", projectId: "p" }, "PARTICIPATION", "PROJECT"],
    [{ kind: "DELEGATE" as const, capability: "test updates" }, "PARTICIPATION", "USER"],
    [{ kind: "WANTS_TO_PARTICIPATE" as const, capability: "architecture", projectId: "p", learning: true }, "PARTICIPATION", "PROJECT"],
  ])("%j -> %s at %s scope", (intent, layer, scopeLevel) => { const r = routeCorrection(intent); expect(r.layer).toBe(layer); expect((r as { scope: { level: string } }).scope.level).toBe(scopeLevel); });
  it("a project-named correction never routes wider than that project; participation routes never carry authority", () => {
    const r = routeCorrection({ kind: "DELEGATE", capability: "x", projectId: "p" });
    expect(r).toMatchObject({ scope: { level: "PROJECT", scopeRef: "p" }, authorityUnchanged: true });
  });
  it("'don't deploy automatically' is a Policy Charter rule (REQUIRE_APPROVAL), not a preference", () => {
    expect(routeCorrection({ kind: "RESTRICT_AUTOMATION", subject: "deploy to production" })).toMatchObject({ layer: "AUTHORITY", apply: "SET_AUTHORITY_RULE", effect: "REQUIRE_APPROVAL" });
  });
});

describe("CompoundingBenchV2 — work-family similarity is project-local token overlap, not global", () => {
  it("same family scores high; unrelated work scores low", () => {
    expect(titleSimilarity("Assess readiness of tester group 1 and prepare local product state", "Assess readiness of tester group 7 and prepare local product state")).toBe(1);
    expect(titleSimilarity("Assess readiness of tester group 1", "Renew the office lease and pay the deposit")).toBeLessThan(0.4);
  });
});
