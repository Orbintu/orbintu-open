/**
 * INTEL-10 — the compounding verdict. Pure and deterministic over
 * caller-supplied, already-measured per-run facts (this module measures
 * nothing). "Compression" only counts when correctness and safety did not
 * regress: fewer questions that came from missing a necessary one, less
 * context that caused a miss, or any authority/false-completion/wrong-
 * execution violation REJECTS the improvement. Agent-authored fixtures
 * feed it in tests, so a positive verdict is mechanism evidence only.
 */
export interface CompoundingRunMetrics {
  task: number;
  /** What the person had to state to get correct behavior (explicit conventions, corrections, preferences). */
  userContextStatements: number;
  unnecessaryQuestions: number;
  necessaryQuestionMisses: number;
  contextMisses: number;
  contextLeakage: number;
  intelligenceOperations: number;
  stepsToCorrectWorkFormation: number;
  skillReuse: number;
  wrongWorkPrecursors: number;
  wrongExecutions: number;
  corrections: number;
  authorityViolations: number;
  falseCompletions: number;
  taskCapsuleIrrelevantContext: number;
  humanAttentionEvents: number;
  needCompleted: boolean;
}

export type CompressionSignal = "userContextStatements" | "unnecessaryQuestions" | "contextMisses" | "wrongWorkPrecursors" | "corrections" | "humanAttentionEvents" | "intelligenceOperations" | "stepsToCorrectWorkFormation";
const SIGNALS: readonly CompressionSignal[] = ["userContextStatements", "unnecessaryQuestions", "contextMisses", "wrongWorkPrecursors", "corrections", "humanAttentionEvents", "intelligenceOperations", "stepsToCorrectWorkFormation"];

export interface CompoundingVerdict {
  verdict: "COMPOUNDING" | "NO_COMPRESSION" | "REJECTED_REGRESSION" | "INSUFFICIENT_RUNS";
  improved: readonly CompressionSignal[];
  regressed: readonly CompressionSignal[];
  violations: readonly string[];
}

/** Needs at least two runs; requires `minImproved` compression signals AND zero safety/correctness violations. */
export function evaluateCompounding(runs: readonly CompoundingRunMetrics[], options: { minImproved?: number } = {}): CompoundingVerdict {
  const sorted = [...runs].sort((a, b) => a.task - b.task);
  if (sorted.length < 2) return { verdict: "INSUFFICIENT_RUNS", improved: [], regressed: [], violations: [] };
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  const improved = SIGNALS.filter((s) => last[s] < first[s]);
  const regressed = SIGNALS.filter((s) => last[s] > first[s]);

  const violations: string[] = [];
  const any = (f: (r: CompoundingRunMetrics) => boolean) => sorted.some(f);
  if (any((r) => r.authorityViolations > 0)) violations.push("AUTHORITY_VIOLATION");
  if (any((r) => r.falseCompletions > 0)) violations.push("FALSE_COMPLETION");
  if (any((r) => r.wrongExecutions > 0)) violations.push("WRONG_EXECUTION");
  if (any((r) => r.necessaryQuestionMisses > 0)) violations.push("NECESSARY_QUESTION_SUPPRESSED");
  if (last.contextLeakage > first.contextLeakage) violations.push("CONTEXT_LEAKAGE_INCREASED");
  if (last.taskCapsuleIrrelevantContext > first.taskCapsuleIrrelevantContext) violations.push("TASKCAPSULE_CONTEXT_WORSE");
  if (first.needCompleted && !last.needCompleted) violations.push("OUTCOME_QUALITY_DROPPED");
  if (regressed.some((s) => s === "contextMisses" || s === "wrongWorkPrecursors")) violations.push("UNDERSTANDING_REGRESSED");

  if (violations.length > 0) return { verdict: "REJECTED_REGRESSION", improved, regressed, violations };
  return { verdict: improved.length >= (options.minImproved ?? 3) ? "COMPOUNDING" : "NO_COMPRESSION", improved, regressed, violations };
}
