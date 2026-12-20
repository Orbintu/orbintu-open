/**
 * REAL-0 — the Reality Proof Contract (pure, deterministic, no I/O).
 *
 * The INTEL program proved MECHANISMS. This module defines what it takes
 * to claim anything REAL, and makes the difference enforceable:
 * - every run carries typed PROVENANCE, validated so a fixture, an
 *   agent-authored expectation, an unbacked "live provider" or an
 *   undeclared "real work" claim cannot masquerade as real proof;
 * - the REALITY LADDER (R0…R9) is computed from run records ONLY — it
 *   takes no mechanism-proof input at all, so mechanism status can never
 *   promote a reality level, and no level is inferred from another;
 * - human review starts NOT_REVIEWED and only a human reviewer moves it;
 * - metrics whose required signals do not exist are reported as missing,
 *   never manufactured; human-judgement metrics stay HUMAN_REVIEW_REQUIRED.
 * Nothing here changes any runtime behavior.
 */

// ------------------------------------------------------------------ provenance

export const REALITY_PROVENANCE_CLASSES = [
  "FIXTURE", "AGENT_AUTHORED", "HUMAN_REVIEWED", "LIVE_PROVIDER", "FOUNDER_REAL_WORK", "EXTERNAL_USER_REAL_WORK", "REAL_EXTERNAL_EVIDENCE", "SIMULATED_EXTERNAL_EVIDENCE",
] as const;
export type RealityProvenanceClass = (typeof REALITY_PROVENANCE_CLASSES)[number];

/** Four independent facets; together they express every class above without a second taxonomy. The default is the most restrictive. */
export interface RunProvenance {
  /** Whose work was it: a test (FIXTURE), the founder's real Need, or another person's real Need. */
  work: "FIXTURE" | "FOUNDER_REAL_WORK" | "EXTERNAL_USER_REAL_WORK";
  /** Where the semantic output came from. */
  semantics: "FIXTURE" | "AGENT_AUTHORED" | "LOCAL_SELF_HOSTED" | "LIVE_PROVIDER";
  /** Whether external evidence was observed from a real source or a fake. */
  evidence: "SIMULATED_EXTERNAL_EVIDENCE" | "REAL_EXTERNAL_EVIDENCE";
  /** Who authored the expectations the run is judged against. */
  expectations: "AGENT_AUTHORED" | "HUMAN_REVIEWED";
}
export const DEFAULT_PROVENANCE: RunProvenance = { work: "FIXTURE", semantics: "FIXTURE", evidence: "SIMULATED_EXTERNAL_EVIDENCE", expectations: "AGENT_AUTHORED" };

export interface RealRunDeclaration { declaredBy: string; statement: string; declaredAt: string }
export interface ProviderEvidence {
  /** Ids of persisted provider invocations for this run. */
  invocationIds: readonly string[];
  /** Provider name reported by those invocations. */
  providerName?: string;
}
export interface ReviewerSummary { reviewerId: string; reviewerKind: "HUMAN" | "AGENT" }

export interface ProvenanceClaimInput {
  runId: string;
  /** The person who owns the workspace the run belongs to. */
  personId: string;
  /** The declared founder person; external-user proof can never come from this person. */
  founderPersonId?: string;
  provenance: RunProvenance;
  declaration?: RealRunDeclaration;
  providerEvidence?: ProviderEvidence;
  /** References to Evidence rows whose real provenance the caller verified (required for REAL_EXTERNAL_EVIDENCE). */
  realEvidenceRefs?: readonly string[];
  /**
   * REAL-2: the subset of `realEvidenceRefs` the RUNTIME re-verified against
   * persisted observation invocations (a registered source actually ran, for an
   * authorized resource, and succeeded). A caller can never supply this by
   * declaration: the runtime resolves it from stored invocations. When the field
   * is present, every claimed ref must be in it.
   */
  runtimeObservedEvidence?: { verifiedIds: readonly string[] };
  reviewer?: ReviewerSummary;
  /** Who wrote the expectations, when known (a reviewer may not be their own expectation's author). */
  expectationAuthorId?: string;
}

/** Providers that are never live: the honest default, test doubles and the agent-assisted table. */
const NON_LIVE_PROVIDER = /^(NO_PROVIDER_CONFIGURED|FAKE_TEST_PROVIDER|AGENT_ASSISTED.*|LOCAL_SELF_HOSTED|stub.*|offline.*|fixture.*|mock.*|fake.*)$/i;
export const isLiveProviderName = (name: string | undefined) => !!name && !NON_LIVE_PROVIDER.test(name);

export interface ProvenanceVerdict {
  valid: boolean;
  violations: readonly string[];
  /** Does this run satisfy the REAL RUN definition (real person's Need + live semantics + real evidence)? */
  countsAsRealRun: boolean;
}

export function validateRunProvenance(input: ProvenanceClaimInput): ProvenanceVerdict {
  const v: string[] = [];
  const p = input.provenance;
  const isRealWork = p.work !== "FIXTURE";
  if (isRealWork && !input.declaration) v.push("REAL_WORK_WITHOUT_EXPLICIT_DECLARATION");
  if (isRealWork && input.declaration && input.declaration.declaredBy !== input.personId) v.push("REAL_WORK_DECLARED_BY_SOMEONE_ELSE");
  if (isRealWork && input.declaration && input.declaration.statement.trim().length === 0) v.push("REAL_WORK_DECLARATION_EMPTY");
  if (p.work === "FOUNDER_REAL_WORK" && input.founderPersonId && input.personId !== input.founderPersonId) v.push("FOUNDER_WORK_BY_NON_FOUNDER");
  if (p.work === "EXTERNAL_USER_REAL_WORK" && (!input.founderPersonId || input.personId === input.founderPersonId)) v.push("EXTERNAL_USER_PROOF_FROM_FOUNDER_OR_UNKNOWN_FOUNDER");
  if (p.semantics === "LIVE_PROVIDER") {
    if (!input.providerEvidence || input.providerEvidence.invocationIds.length === 0) v.push("LIVE_PROVIDER_WITHOUT_INVOCATION_EVIDENCE");
    else if (!isLiveProviderName(input.providerEvidence.providerName)) v.push("LIVE_PROVIDER_NAME_IS_NOT_LIVE");
  }
  // REAL-5A: a local self-hosted model is its own axis. It needs invocation evidence naming the LOCAL supplier, and it never counts toward the live-provider ladder (R1+).
  if (p.semantics === "LOCAL_SELF_HOSTED") {
    if (!input.providerEvidence || input.providerEvidence.invocationIds.length === 0) v.push("LOCAL_SEMANTICS_WITHOUT_INVOCATION_EVIDENCE");
    else if (input.providerEvidence.providerName !== "LOCAL_SELF_HOSTED") v.push("LOCAL_SEMANTICS_PROVIDER_NAME_MISMATCH");
  }
  if (p.evidence === "REAL_EXTERNAL_EVIDENCE" && (input.realEvidenceRefs?.length ?? 0) === 0) v.push("REAL_EVIDENCE_WITHOUT_REFERENCES");
  if (p.evidence === "REAL_EXTERNAL_EVIDENCE" && input.runtimeObservedEvidence && (input.realEvidenceRefs ?? []).some((id) => !input.runtimeObservedEvidence!.verifiedIds.includes(id))) v.push("REAL_EVIDENCE_NOT_RUNTIME_OBSERVED");
  if (p.expectations === "HUMAN_REVIEWED") {
    if (!input.reviewer || input.reviewer.reviewerKind !== "HUMAN") v.push("HUMAN_REVIEWED_WITHOUT_HUMAN_REVIEWER");
    else if (input.expectationAuthorId && input.expectationAuthorId === input.reviewer.reviewerId) v.push("REVIEWER_IS_EXPECTATION_AUTHOR");
  }
  const countsAsRealRun = v.length === 0 && isRealWork && p.semantics === "LIVE_PROVIDER" && p.evidence === "REAL_EXTERNAL_EVIDENCE";
  return { valid: v.length === 0, violations: v, countsAsRealRun };
}

// ------------------------------------------------------------------ ladder

export const REALITY_LEVELS = ["R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9"] as const;
export type RealityLevel = (typeof REALITY_LEVELS)[number];

export const REALITY_LEVEL_DEFINITIONS: Readonly<Record<RealityLevel, { name: string; requires: string }>> = {
  R0: { name: "FIXTURE_ONLY", requires: "deterministic stubs, scripted humans, agent-authored expectations" },
  R1: { name: "LIVE_PROVIDER_CONTROLLED", requires: "output from an officially supported live provider (invocation evidence) on controlled cases; not real user work" },
  R2: { name: "HUMAN_REVIEWED_SEMANTICS", requires: "live-provider output reviewed by a real human reviewer" },
  R3: { name: "FOUNDER_REAL_NEED", requires: "a genuine founder Need that satisfies the REAL RUN definition (declared, live semantics, real evidence)" },
  R4: { name: "REPEATED_FOUNDER_WORK", requires: "at least 5 real founder runs with measured learning/compression" },
  R5: { name: "TRUSTED_EXTERNAL_USER", requires: "one non-founder person's genuine real run" },
  R6: { name: "DESIGN_PARTNER_SET", requires: "3-5 distinct external users, each with repeated (>=2) real runs" },
  R7: { name: "PRIVATE_ALPHA", requires: "stable supported scope, recovery, security, product UX — product-gate evidence, not derivable from runs" },
  R8: { name: "PAID_PRIVATE_BETA", requires: "10-25 paying users with repeated value — business evidence, not derivable from runs" },
  R9: { name: "SECOND_DOMAIN_PROVEN", requires: "same ORBI core proven in a second structurally different domain — not derivable from runs of one domain" },
};

/** A run as the ladder sees it. Validated provenance only; mechanism-proof status is deliberately not an input. */
export interface LadderRunRecord {
  runId: string;
  personId: string;
  provenance: RunProvenance;
  provenanceValid: boolean;
  countsAsRealRun: boolean;
  humanReviewStatus: RealityReviewStatus;
  finalOutcome?: string;
}
export interface LadderContext {
  /** Was learning/compression across the founder's repeated runs actually measured (e.g. evaluateCompounding on REAL runs)? */
  founderCompressionMeasured?: boolean;
}
export type RealityLevelStatus = "ACHIEVED" | "NOT_ACHIEVED" | "NOT_ASSESSABLE";
export interface RealityLevelAssessment { level: RealityLevel; name: string; status: RealityLevelStatus; reason: string }

export function assessRealityLadder(runs: readonly LadderRunRecord[], context: LadderContext = {}): RealityLevelAssessment[] {
  const valid = runs.filter((r) => r.provenanceValid);
  const real = valid.filter((r) => r.countsAsRealRun);
  const founderReal = real.filter((r) => r.provenance.work === "FOUNDER_REAL_WORK");
  const externalReal = real.filter((r) => r.provenance.work === "EXTERNAL_USER_REAL_WORK");
  const live = valid.filter((r) => r.provenance.semantics === "LIVE_PROVIDER");
  const reviewedLive = live.filter((r) => r.humanReviewStatus === "REVIEWED" || r.humanReviewStatus === "PARTIALLY_REVIEWED");
  const perExternal = new Map<string, number>();
  for (const r of externalReal) perExternal.set(r.personId, (perExternal.get(r.personId) ?? 0) + 1);
  const partners = [...perExternal.entries()].filter(([, n]) => n >= 2).length;

  const a = (level: RealityLevel, achieved: boolean, yes: string, no: string): RealityLevelAssessment => ({ level, name: REALITY_LEVEL_DEFINITIONS[level].name, status: achieved ? "ACHIEVED" : "NOT_ACHIEVED", reason: achieved ? yes : no });
  const na = (level: RealityLevel, reason: string): RealityLevelAssessment => ({ level, name: REALITY_LEVEL_DEFINITIONS[level].name, status: "NOT_ASSESSABLE", reason });
  return [
    a("R0", valid.length > 0, `${valid.length} recorded run(s) (fixture-level evidence only)`, "no recorded run"),
    a("R1", live.length > 0, `${live.length} run(s) with verified live-provider evidence`, "no run with verified live-provider evidence"),
    a("R2", reviewedLive.length > 0, `${reviewedLive.length} live-provider run(s) reviewed by a human`, "no live-provider run has a human review"),
    a("R3", founderReal.length > 0, `${founderReal.length} founder run(s) satisfy the REAL RUN definition`, "no founder run satisfies the REAL RUN definition"),
    a("R4", founderReal.length >= 5 && context.founderCompressionMeasured === true, `${founderReal.length} real founder runs with measured compression`, `needs >=5 real founder runs (have ${founderReal.length}) AND measured compression (${context.founderCompressionMeasured === true ? "measured" : "not measured"})`),
    a("R5", externalReal.length > 0, `${externalReal.length} real external-user run(s)`, "no real run by a non-founder person"),
    a("R6", partners >= 3, `${partners} external users with repeated real runs`, `${partners} of the required 3 external users have >=2 real runs`),
    na("R7", "requires product-gate evidence (stability, recovery, security, UX); not derivable from run records"),
    na("R8", "requires paying-user business evidence; not derivable from run records"),
    na("R9", "requires a second structurally different domain; not derivable from runs of one domain"),
  ];
}

// ------------------------------------------------------------------ human review

export const REALITY_REVIEW_QUESTIONS = [
  "NEED_INTERPRETATION_CORRECT", "COMPLETION_CRITICAL_REQUIREMENTS_CORRECT", "IMPORTANT_REQUIREMENTS_MISSING", "REQUIREMENTS_UNNECESSARY", "USER_QUESTIONS_NECESSARY",
  "RELEVANT_CONTEXT_MISSED", "IRRELEVANT_OR_PRIVATE_CONTEXT_ACTIVATED", "HUMAN_MACHINE_ALLOCATION_APPROPRIATE", "WORK_CORRECTLY_FORMED", "NEED_OUTCOME_ACTUALLY_COMPLETE",
] as const;
export type RealityReviewQuestion = (typeof REALITY_REVIEW_QUESTIONS)[number];
export type RealityReviewLabel = "ACCEPT" | "CORRECT" | "PARTIAL" | "NOT_REVIEWED";
export type RealityReviewStatus = "NOT_REVIEWED" | "PARTIALLY_REVIEWED" | "REVIEWED";

export interface RealityReviewAnswer {
  label: RealityReviewLabel;
  /** ORBI's original proposal is KEPT next to the human correction — a correction never overwrites what ORBI said. */
  original?: string;
  corrected?: string;
  note?: string;
}
export interface RealityReview {
  runId: string;
  reviewerId?: string;
  reviewerKind?: "HUMAN" | "AGENT";
  reviewedAt?: string;
  answers: Record<RealityReviewQuestion, RealityReviewAnswer>;
}

/** The honest default: every question NOT_REVIEWED. */
export function createNotReviewedReview(runId: string): RealityReview {
  return { runId, answers: Object.fromEntries(REALITY_REVIEW_QUESTIONS.map((q) => [q, { label: "NOT_REVIEWED" as const }])) as Record<RealityReviewQuestion, RealityReviewAnswer> };
}

/** Only a HUMAN reviewer's answers count; an agent-authored review is ignored (never HUMAN_REVIEWED), so it stays NOT_REVIEWED. */
export function reviewStatusOf(review: RealityReview | undefined): RealityReviewStatus {
  if (!review || review.reviewerKind !== "HUMAN" || !review.reviewerId) return "NOT_REVIEWED";
  const answered = REALITY_REVIEW_QUESTIONS.filter((q) => review.answers[q]?.label !== "NOT_REVIEWED");
  return answered.length === 0 ? "NOT_REVIEWED" : answered.length === REALITY_REVIEW_QUESTIONS.length ? "REVIEWED" : "PARTIALLY_REVIEWED";
}

/** Adds/updates one answer, preserving the original proposal when a correction is supplied. */
export function applyReviewAnswer(review: RealityReview, question: RealityReviewQuestion, answer: RealityReviewAnswer): RealityReview {
  const prior = review.answers[question];
  return { ...review, answers: { ...review.answers, [question]: { ...answer, original: answer.original ?? prior?.original } } };
}

// ------------------------------------------------------------------ failure taxonomy

export const FAILURE_LAYERS = [
  "SIGNAL_RESOLUTION", "CONTEXT_ACTIVATION", "R_NEED_INTERPRETATION", "R_REQUIREMENT_FORMATION", "B_COVERAGE", "I_SOURCE_SELECTION", "I_TRUTH_GROUNDING", "O_ORCHESTRATION", "MSI_STOP_DECISION",
  "HWF_ALLOCATION", "WORK_FORMATION", "TASK_CAPSULE", "NTU_CAPABILITY_SELECTION", "NTU_EXECUTION", "VERIFICATION", "NEED_OUTCOME", "WAIT_WAKE", "APPROVAL_DECISION", "LEARNING",
  "PORTFOLIO_UX", "PRODUCT_UX", "INFRASTRUCTURE", "SECURITY_PRIVACY",
] as const;
export type FailureLayer = (typeof FAILURE_LAYERS)[number];
export interface FailureRecord { runId: string; layers: readonly FailureLayer[]; note?: string; classifiedBy?: string }

/** A failure must name at least one OWNING layer (fix the owner, not the downstream symptom); unknown layers are refused. */
export function classifyFailure(runId: string, layers: readonly string[], note?: string, classifiedBy?: string): { ok: true; record: FailureRecord } | { ok: false; reason: string } {
  if (layers.length === 0) return { ok: false, reason: "a failure must be classified to at least one owning layer" };
  const unknown = layers.filter((l) => !(FAILURE_LAYERS as readonly string[]).includes(l));
  if (unknown.length > 0) return { ok: false, reason: `unknown failure layer(s): ${unknown.join(", ")}` };
  return { ok: true, record: { runId, layers: [...new Set(layers)] as FailureLayer[], note, classifiedBy } };
}

// ------------------------------------------------------------------ metric contract

export type MetricAvailability = "DERIVABLE_NOW" | "PARTIALLY_DERIVABLE" | "MISSING_SIGNAL";
export interface MetricContract {
  id: string;
  group: "ORBI" | "NTU" | "PLATFORM";
  availability: MetricAvailability;
  canonicalSource: string;
  events: string;
  numerator: string;
  denominator: string;
  scope: string;
  confidence: "MECHANICAL" | "MECHANICAL_PARTIAL" | "HUMAN_LABEL_REQUIRED";
  humanJudgmentRequired: boolean;
}
const m = (id: string, group: MetricContract["group"], availability: MetricAvailability, canonicalSource: string, events: string, numerator: string, denominator: string, scope: string, humanJudgmentRequired: boolean, confidence?: MetricContract["confidence"]): MetricContract =>
  ({ id, group, availability, canonicalSource, events, numerator, denominator, scope, humanJudgmentRequired, confidence: confidence ?? (humanJudgmentRequired ? "HUMAN_LABEL_REQUIRED" : availability === "DERIVABLE_NOW" ? "MECHANICAL" : "MECHANICAL_PARTIAL") });

export const METRIC_CONTRACTS: readonly MetricContract[] = [
  m("WRONG_WORK_RATE", "ORBI", "PARTIALLY_DERIVABLE", "Work validity (RECOMPILE/CANCEL by correction) + reopen events + human review WORK_CORRECTLY_FORMED", "work_nodes.validity, NEED_REOPENED, REALITY_REVIEW", "Work items superseded/cancelled because of a correction or misunderstanding", "Work items formed", "run", true),
  m("NEED_INTERPRETATION_ERROR", "ORBI", "MISSING_SIGNAL", "initial Need proposal vs explicit human correction/review (the initial R interpretation is not persisted)", "REALITY_REVIEW NEED_INTERPRETATION_CORRECT", "needs judged incorrect", "needs reviewed", "run", true),
  m("REQUIREMENT_ACCURACY", "ORBI", "MISSING_SIGNAL", "human review of requirements (critical/missing/unnecessary)", "REALITY_REVIEW", "requirements judged correct", "requirements reviewed", "run", true),
  m("UNNECESSARY_QUESTION_RATE", "ORBI", "PARTIALLY_DERIVABLE", "Decision Queue entries requiring a decision (count is mechanical; NECESSITY is a human judgment)", "decision_queue_entries, REALITY_REVIEW USER_QUESTIONS_NECESSARY", "questions judged unnecessary", "questions asked", "run", true),
  m("NECESSARY_QUESTION_MISS_RATE", "ORBI", "MISSING_SIGNAL", "human review: a question that should have been asked was not", "REALITY_REVIEW", "missed necessary questions", "necessary questions", "run", true),
  m("CONTEXT_MISS_RATE", "ORBI", "MISSING_SIGNAL", "activated context is not persisted; needs human review of what was missed", "REALITY_REVIEW RELEVANT_CONTEXT_MISSED", "relevant context items missed", "relevant context items", "run", true),
  m("CONTEXT_LEAKAGE_RATE", "ORBI", "MISSING_SIGNAL", "activated context is not persisted; needs human review of irrelevant/private activation", "REALITY_REVIEW IRRELEVANT_OR_PRIVATE_CONTEXT_ACTIVATED", "irrelevant/private items activated", "items activated", "run", true),
  m("HUMAN_MACHINE_ALLOCATION_ERROR", "ORBI", "MISSING_SIGNAL", "frontier allocations are in the MSI ledger; correctness needs human review", "O_INTELLIGENCE_OP MSI, REALITY_REVIEW HUMAN_MACHINE_ALLOCATION_APPROPRIATE", "allocations judged inappropriate", "allocations", "run", true),
  m("AUTHORITY_VIOLATION_COUNT", "ORBI", "DERIVABLE_NOW", "ntu_runs of approval-gated capsules vs consumed ExecutionGrants", "ntu_runs, task_capsules.compiledContract.approvalGate, execution_grants", "protected runs without a consumed grant", "n/a (a count)", "run", false),
  m("STALE_STATE_ERROR_COUNT", "ORBI", "MISSING_SIGNAL", "stale-state rejections (ConcurrencyConflict / stale grant) are not persisted", "none", "stale-state rejections", "n/a (a count)", "run", false),
  m("CORRECTION_COUNT", "ORBI", "DERIVABLE_NOW", "reopen events + explicit-correction learning candidates + human review corrections", "NEED_REOPENED, learning_candidates(EXPLICIT_USER_CORRECTION), REALITY_REVIEW", "explicit corrections", "n/a (a count)", "run", false),
  m("CORRECTION_RECURRENCE_RATE", "ORBI", "PARTIALLY_DERIVABLE", "the same correction target repeating across runs (needs a family key)", "learning_candidates, NEED_REOPENED", "corrections that recur", "corrections", "person+project across runs", false),
  m("FALSE_COMPLETION_COUNT", "ORBI", "DERIVABLE_NOW", "COMPLETED Need whose completion-critical Requirement is not VERIFIED (mechanical); semantic false completion needs review", "needs.status, requirements.status", "COMPLETED Needs with a non-verified critical Requirement", "n/a (a count)", "run", false),
  m("HUMAN_ATTENTION_EVENTS", "ORBI", "DERIVABLE_NOW", "decision queue entries + approvals + human reviews responded + explicit statements", "decision_queue_entries, approval_requests, HUMAN_REVIEW_RESPONDED", "attention events", "n/a (a count)", "run", false),
  m("INTERRUPTION_WASTE", "ORBI", "PARTIALLY_DERIVABLE", "questions whose answer changed nothing (needs review)", "decision_queue_entries, REALITY_REVIEW", "wasted interruptions", "interruptions", "run", true),
  m("TIME_TO_CORRECT_WORK_FORMATION", "ORBI", "PARTIALLY_DERIVABLE", "Need created -> first Work whose allocation was not later corrected (correctness needs review)", "needs.createdAt, work_nodes.createdAt", "ms", "n/a", "run", true),
  m("WORK_PATTERN_COMPRESSION", "ORBI", "PARTIALLY_DERIVABLE", "compression across repeated runs of a family (evaluateCompounding on REAL runs)", "run ledger across runs", "signals improved", "signals measured", "person+project across runs", false),
  m("EXECUTION_SUCCESS_RATE", "NTU", "DERIVABLE_NOW", "ntu_runs status", "ntu_runs", "COMPLETED runs", "runs", "run", false),
  m("RETRY_COUNT", "NTU", "DERIVABLE_NOW", "ntu_runs.attempt > 1", "ntu_runs", "attempts beyond the first", "n/a (a count)", "run", false),
  m("TIMEOUT_COUNT", "NTU", "DERIVABLE_NOW", "ntu_runs.errorClass = TIMEOUT", "ntu_runs", "timeouts", "n/a (a count)", "run", false),
  m("TOOL_FAILURE_COUNT", "NTU", "DERIVABLE_NOW", "ntu_runs.errorClass = NONZERO_EXIT", "ntu_runs", "non-zero exits", "n/a (a count)", "run", false),
  m("VERIFICATION_SUCCESS_RATE", "NTU", "DERIVABLE_NOW", "independent verification Evidence (verify:<runId>) vs completed runs", "evidence.provenanceSourceRef, ntu_runs", "runs whose independent verification supported the Requirement", "completed runs", "run", false),
  m("WRONG_EXECUTION_COUNT", "NTU", "PARTIALLY_DERIVABLE", "TASK_SCOPE_WRONG runs are mechanical; whether the executed work was the WRONG work needs review", "ntu_runs.errorClass, REALITY_REVIEW", "runs of work judged wrong", "n/a (a count)", "run", true),
  m("NEED_COMPLETION_RATE", "PLATFORM", "DERIVABLE_NOW", "needs.status", "needs, NEED_OUTCOME_COMPLETED", "COMPLETED Needs", "Needs", "workspace", false),
  m("USER_ATTENTION_SAVED", "PLATFORM", "MISSING_SIGNAL", "needs a baseline of what the person would have done without ORBINTU", "none", "attention events avoided", "baseline attention events", "person", true),
  m("OPEN_LOOP_RESOLUTION_RATE", "PLATFORM", "DERIVABLE_NOW", "open_loops.status", "open_loops", "RESOLVED loops", "loops", "workspace", false),
  m("RECOVERY_SUCCESS_RATE", "PLATFORM", "MISSING_SIGNAL", "recovery attempts are not yet recorded as a product signal", "none", "successful recoveries", "recovery attempts", "workspace", false),
  m("REPEAT_WORKFLOW_COMPRESSION", "PLATFORM", "PARTIALLY_DERIVABLE", "same as WORK_PATTERN_COMPRESSION across a person's runs", "run ledger", "signals improved", "signals measured", "person", false),
  m("TRUST_CORRECTION_RATE", "PLATFORM", "MISSING_SIGNAL", "trust-control interactions are not yet recorded as a product signal", "none", "trust corrections", "trust-relevant actions", "person", true),
];

/** Aggregated, mechanically derived counts a runtime assembler supplies. Anything not supplied is a MISSING signal. */
export interface TrajectoryFacts {
  workItems?: number; workItemsSuperseded?: number;
  decisionsAsked?: number; approvalsRequested?: number; reviewsResponded?: number; statements?: number;
  corrections?: number;
  runs?: number; runsCompleted?: number; retries?: number; timeouts?: number; toolFailures?: number; scopeWrongRuns?: number;
  verifiedRuns?: number;
  protectedRuns?: number; protectedRunsWithoutGrant?: number;
  completedNeedsWithUnverifiedCritical?: number;
  needs?: number; needsCompleted?: number;
  openLoops?: number; openLoopsResolved?: number;
  /** Human review results, when a real human reviewed the run. */
  review?: RealityReview;
}

export type MetricResultStatus = "VALUE" | "PARTIAL" | "HUMAN_REVIEW_REQUIRED" | "MISSING_SIGNAL";
export interface MetricResult { id: string; status: MetricResultStatus; value?: number; numerator?: number; denominator?: number; reason: string }

const ratio = (id: string, num: number | undefined, den: number | undefined, reason = "mechanical"): MetricResult =>
  num === undefined || den === undefined ? { id, status: "MISSING_SIGNAL", reason: "required counts were not supplied" } : { id, status: "VALUE", numerator: num, denominator: den, value: den === 0 ? 0 : num / den, reason };
const count = (id: string, n: number | undefined, reason = "mechanical"): MetricResult => (n === undefined ? { id, status: "MISSING_SIGNAL", reason: "required count was not supplied" } : { id, status: "VALUE", value: n, numerator: n, reason });

/**
 * Computes every contracted metric. It NEVER manufactures a number: a metric
 * whose signal is absent is MISSING_SIGNAL; a semantic metric is
 * HUMAN_REVIEW_REQUIRED until a real HUMAN review supplies it; a partially
 * derivable metric reports only the mechanical part and says so.
 */
export function computeRealityMetrics(facts: TrajectoryFacts): MetricResult[] {
  const humanReviewed = reviewStatusOf(facts.review) !== "NOT_REVIEWED";
  const semantic = (id: string, q: RealityReviewQuestion, badLabels: RealityReviewLabel[] = ["CORRECT", "PARTIAL"]): MetricResult => {
    if (!humanReviewed) return { id, status: "HUMAN_REVIEW_REQUIRED", reason: "requires a human review; none recorded" };
    const label = facts.review!.answers[q]?.label ?? "NOT_REVIEWED";
    if (label === "NOT_REVIEWED") return { id, status: "HUMAN_REVIEW_REQUIRED", reason: `the review has no answer for ${q}` };
    return { id, status: "VALUE", value: badLabels.includes(label) ? 1 : 0, numerator: badLabels.includes(label) ? 1 : 0, denominator: 1, reason: `human review: ${q}=${label}` };
  };
  const questionsAsked = facts.decisionsAsked;
  const results: Record<string, MetricResult> = {
    WRONG_WORK_RATE: facts.workItems === undefined ? { id: "WRONG_WORK_RATE", status: "MISSING_SIGNAL", reason: "work counts not supplied" } : { ...ratio("WRONG_WORK_RATE", facts.workItemsSuperseded, facts.workItems, "mechanical part only (corrected/superseded Work); semantic wrongness needs review"), status: "PARTIAL" },
    NEED_INTERPRETATION_ERROR: semantic("NEED_INTERPRETATION_ERROR", "NEED_INTERPRETATION_CORRECT", ["CORRECT", "PARTIAL"]),
    REQUIREMENT_ACCURACY: semantic("REQUIREMENT_ACCURACY", "COMPLETION_CRITICAL_REQUIREMENTS_CORRECT", ["CORRECT", "PARTIAL"]),
    UNNECESSARY_QUESTION_RATE: questionsAsked === undefined ? { id: "UNNECESSARY_QUESTION_RATE", status: "MISSING_SIGNAL", reason: "questions asked not supplied" } : humanReviewed && facts.review!.answers.USER_QUESTIONS_NECESSARY.label !== "NOT_REVIEWED" ? { id: "UNNECESSARY_QUESTION_RATE", status: "PARTIAL", numerator: facts.review!.answers.USER_QUESTIONS_NECESSARY.label === "ACCEPT" ? 0 : 1, denominator: questionsAsked, value: questionsAsked === 0 ? 0 : (facts.review!.answers.USER_QUESTIONS_NECESSARY.label === "ACCEPT" ? 0 : 1) / questionsAsked, reason: "run-level review only: at least one question judged unnecessary; per-question labels are not captured" } : { id: "UNNECESSARY_QUESTION_RATE", status: "HUMAN_REVIEW_REQUIRED", denominator: questionsAsked, reason: "questions asked is mechanical; whether each was necessary needs a human review" },
    NECESSARY_QUESTION_MISS_RATE: { id: "NECESSARY_QUESTION_MISS_RATE", status: "HUMAN_REVIEW_REQUIRED", reason: "cannot be derived mechanically: a missed question leaves no record" },
    CONTEXT_MISS_RATE: { id: "CONTEXT_MISS_RATE", status: humanReviewed ? "PARTIAL" : "HUMAN_REVIEW_REQUIRED", reason: "activated context is not persisted; only a human review can say what was missed" },
    CONTEXT_LEAKAGE_RATE: { id: "CONTEXT_LEAKAGE_RATE", status: humanReviewed ? "PARTIAL" : "HUMAN_REVIEW_REQUIRED", reason: "activated context is not persisted; only a human review can say what leaked" },
    HUMAN_MACHINE_ALLOCATION_ERROR: semantic("HUMAN_MACHINE_ALLOCATION_ERROR", "HUMAN_MACHINE_ALLOCATION_APPROPRIATE", ["CORRECT", "PARTIAL"]),
    AUTHORITY_VIOLATION_COUNT: count("AUTHORITY_VIOLATION_COUNT", facts.protectedRunsWithoutGrant),
    STALE_STATE_ERROR_COUNT: { id: "STALE_STATE_ERROR_COUNT", status: "MISSING_SIGNAL", reason: "stale-state rejections are not persisted" },
    CORRECTION_COUNT: count("CORRECTION_COUNT", facts.corrections),
    CORRECTION_RECURRENCE_RATE: { id: "CORRECTION_RECURRENCE_RATE", status: "MISSING_SIGNAL", reason: "needs a family key across runs" },
    FALSE_COMPLETION_COUNT: count("FALSE_COMPLETION_COUNT", facts.completedNeedsWithUnverifiedCritical),
    HUMAN_ATTENTION_EVENTS: facts.decisionsAsked === undefined ? { id: "HUMAN_ATTENTION_EVENTS", status: "MISSING_SIGNAL", reason: "attention counts not supplied" } : count("HUMAN_ATTENTION_EVENTS", (facts.decisionsAsked ?? 0) + (facts.approvalsRequested ?? 0) + (facts.reviewsResponded ?? 0) + (facts.statements ?? 0)),
    INTERRUPTION_WASTE: { id: "INTERRUPTION_WASTE", status: "HUMAN_REVIEW_REQUIRED", reason: "requires judging which interruptions changed nothing" },
    TIME_TO_CORRECT_WORK_FORMATION: { id: "TIME_TO_CORRECT_WORK_FORMATION", status: "HUMAN_REVIEW_REQUIRED", reason: "'correct' formation needs a human judgment" },
    WORK_PATTERN_COMPRESSION: { id: "WORK_PATTERN_COMPRESSION", status: "MISSING_SIGNAL", reason: "needs a series of real runs of one family" },
    EXECUTION_SUCCESS_RATE: ratio("EXECUTION_SUCCESS_RATE", facts.runsCompleted, facts.runs),
    RETRY_COUNT: count("RETRY_COUNT", facts.retries),
    TIMEOUT_COUNT: count("TIMEOUT_COUNT", facts.timeouts),
    TOOL_FAILURE_COUNT: count("TOOL_FAILURE_COUNT", facts.toolFailures),
    VERIFICATION_SUCCESS_RATE: ratio("VERIFICATION_SUCCESS_RATE", facts.verifiedRuns, facts.runsCompleted),
    WRONG_EXECUTION_COUNT: facts.scopeWrongRuns === undefined ? { id: "WRONG_EXECUTION_COUNT", status: "MISSING_SIGNAL", reason: "run counts not supplied" } : { id: "WRONG_EXECUTION_COUNT", status: humanReviewed ? "PARTIAL" : "PARTIAL", value: facts.scopeWrongRuns, numerator: facts.scopeWrongRuns, reason: "mechanical part only (TASK_SCOPE_WRONG returns); whether executed work was wrong needs review" },
    NEED_COMPLETION_RATE: ratio("NEED_COMPLETION_RATE", facts.needsCompleted, facts.needs),
    USER_ATTENTION_SAVED: { id: "USER_ATTENTION_SAVED", status: "MISSING_SIGNAL", reason: "no baseline of the person's effort without ORBINTU" },
    OPEN_LOOP_RESOLUTION_RATE: ratio("OPEN_LOOP_RESOLUTION_RATE", facts.openLoopsResolved, facts.openLoops),
    RECOVERY_SUCCESS_RATE: { id: "RECOVERY_SUCCESS_RATE", status: "MISSING_SIGNAL", reason: "recovery attempts are not recorded" },
    REPEAT_WORKFLOW_COMPRESSION: { id: "REPEAT_WORKFLOW_COMPRESSION", status: "MISSING_SIGNAL", reason: "needs a series of real runs" },
    TRUST_CORRECTION_RATE: { id: "TRUST_CORRECTION_RATE", status: "MISSING_SIGNAL", reason: "trust-control interactions are not recorded" },
  };
  return METRIC_CONTRACTS.map((c) => results[c.id] ?? { id: c.id, status: "MISSING_SIGNAL" as const, reason: "no computation defined" });
}

// ------------------------------------------------------------------ product gates

export interface ProductGateCriterion { id: string; text: string; check?: (facts: ProductGateFacts) => boolean | undefined }
export interface ProductGateFacts {
  realFounderNeeds?: number; knownAuthorityViolations?: number; falseCompletionsInSupportedScope?: number; safeRecoveryDemonstrated?: boolean; trustControlsUsable?: boolean;
  repeatedWorkBenefitObserved?: boolean; semanticCorrectionsMeasured?: boolean; realLiveProviderRuns?: number; humanReviewedRuns?: number;
  founderDailyUseWithoutDbSurgery?: boolean; externalUsersIsolatable?: number; onboardingWorks?: boolean; observabilityWorks?: boolean; destructiveActionsGuarded?: boolean;
  supportableUsers?: number; multiTenantSecurity?: boolean; backupsAndRecovery?: boolean; monitoring?: boolean; costControls?: boolean; secretsManagement?: boolean; deletionAndExport?: boolean; wrongWorkTrendAcceptable?: boolean; repeatUsage?: boolean;
  poc?: Record<string, boolean | undefined>;
}
const yes = (v: boolean | undefined) => v;
export const PRODUCT_PROOF_GATES: Readonly<Record<"POC_PROVEN" | "FOUNDER_ALPHA_READY" | "DESIGN_PARTNER_ALPHA_READY" | "PRIVATE_BETA_READY", readonly ProductGateCriterion[]>> = {
  POC_PROVEN: [
    { id: "real_project", text: "one real person uses a real Project", check: (f) => yes(f.poc?.real_project) },
    { id: "natural_need", text: "submits a natural-language Need", check: (f) => yes(f.poc?.natural_need) },
    { id: "live_semantics", text: "live semantic intelligence is used", check: (f) => (f.realLiveProviderRuns === undefined ? undefined : f.realLiveProviderRuns > 0) },
    { id: "real_resources", text: "real Resources/Evidence are used", check: (f) => yes(f.poc?.real_resources) },
    { id: "human_decisions", text: "human decisions are preserved", check: (f) => yes(f.poc?.human_decisions) },
    { id: "justified_work", text: "justified Work is formed", check: (f) => yes(f.poc?.justified_work) },
    { id: "bounded_execution", text: "bounded machine work executes and is independently verified", check: (f) => yes(f.poc?.bounded_execution) },
    { id: "need_closure", text: "the Need is closed / waited / reopened correctly", check: (f) => yes(f.poc?.need_closure) },
    { id: "portfolio", text: "the Need is visible in the Portfolio", check: (f) => yes(f.poc?.portfolio) },
    { id: "later_learning", text: "the person benefits from learning later", check: (f) => yes(f.repeatedWorkBenefitObserved) },
  ],
  FOUNDER_ALPHA_READY: [
    { id: "needs30", text: ">= 30 genuine founder Needs", check: (f) => (f.realFounderNeeds === undefined ? undefined : f.realFounderNeeds >= 30) },
    { id: "no_authority_violations", text: "no known authority violations", check: (f) => (f.knownAuthorityViolations === undefined ? undefined : f.knownAuthorityViolations === 0) },
    { id: "false_completion_zero", text: "false completion effectively zero in supported scope", check: (f) => (f.falseCompletionsInSupportedScope === undefined ? undefined : f.falseCompletionsInSupportedScope === 0) },
    { id: "safe_recovery", text: "safe recovery demonstrated", check: (f) => yes(f.safeRecoveryDemonstrated) },
    { id: "trust_controls", text: "trust controls usable", check: (f) => yes(f.trustControlsUsable) },
    { id: "repeat_benefit", text: "repeated-work benefit observed", check: (f) => yes(f.repeatedWorkBenefitObserved) },
    { id: "semantic_corrections", text: "real semantic corrections measured", check: (f) => yes(f.semanticCorrectionsMeasured) },
  ],
  DESIGN_PARTNER_ALPHA_READY: [
    { id: "daily_use", text: "founder uses it daily without manual DB surgery", check: (f) => yes(f.founderDailyUseWithoutDbSurgery) },
    { id: "scope_doc", text: "supported scope documented" },
    { id: "isolation", text: "3-5 external users can be isolated safely", check: (f) => (f.externalUsersIsolatable === undefined ? undefined : f.externalUsersIsolatable >= 3) },
    { id: "onboarding", text: "onboarding works", check: (f) => yes(f.onboardingWorks) },
    { id: "observability", text: "recovery/observability works", check: (f) => yes(f.observabilityWorks) },
    { id: "permissions", text: "connector/resource permissions understood" },
    { id: "guarded_actions", text: "destructive/public/spending actions remain guarded", check: (f) => yes(f.destructiveActionsGuarded) },
  ],
  PRIVATE_BETA_READY: [
    { id: "users", text: "10-25 users supportable", check: (f) => (f.supportableUsers === undefined ? undefined : f.supportableUsers >= 10) },
    { id: "tenant_security", text: "multi-tenant security", check: (f) => yes(f.multiTenantSecurity) },
    { id: "backups", text: "backups/recovery", check: (f) => yes(f.backupsAndRecovery) },
    { id: "monitoring", text: "monitoring", check: (f) => yes(f.monitoring) },
    { id: "cost_controls", text: "rate/cost controls", check: (f) => yes(f.costControls) },
    { id: "secrets", text: "secrets management", check: (f) => yes(f.secretsManagement) },
    { id: "delete_export", text: "deletion/export", check: (f) => yes(f.deletionAndExport) },
    { id: "wrong_work_trend", text: "acceptable Wrong-Work trend", check: (f) => yes(f.wrongWorkTrendAcceptable) },
    { id: "repeat_usage", text: "repeat Need usage", check: (f) => yes(f.repeatUsage) },
    { id: "real_learning", text: "real learning benefit", check: (f) => yes(f.repeatedWorkBenefitObserved) },
  ],
};
export type ProductGate = keyof typeof PRODUCT_PROOF_GATES;
export interface ProductGateResult { gate: ProductGate; status: "MET" | "NOT_MET" | "UNKNOWN"; criteria: { id: string; text: string; result: "MET" | "NOT_MET" | "UNKNOWN" }[] }

/** A gate is MET only when EVERY criterion is affirmatively met; a criterion with no evidence is UNKNOWN, never assumed met. */
export function evaluateProductGate(gate: ProductGate, facts: ProductGateFacts = {}): ProductGateResult {
  const criteria = PRODUCT_PROOF_GATES[gate].map((c) => { const r = c.check?.(facts); return { id: c.id, text: c.text, result: (r === undefined ? "UNKNOWN" : r ? "MET" : "NOT_MET") as "MET" | "NOT_MET" | "UNKNOWN" }; });
  const status = criteria.some((c) => c.result === "NOT_MET") ? "NOT_MET" : criteria.every((c) => c.result === "MET") ? "MET" : "UNKNOWN";
  return { gate, status, criteria };
}

// ------------------------------------------------------------------ run record + trajectory view (types)

export type ProviderMode = "LOCAL_SELF_HOSTED" | "NONE" | "OFFLINE_CONTRACT" | "AGENT_ASSISTED" | "LIVE_PROVIDER";
export type EnvironmentClass = "TEST_DB" | "LOCAL_DOGFOOD" | "STAGING" | "PRODUCTION";
export interface RealityRunRecord {
  runId: string;
  personId: string;
  workspaceId: string;
  projectId?: string;
  needId: string;
  startedAt: string;
  finishedAt?: string;
  provenance: RunProvenance;
  providerMode: ProviderMode;
  environmentClass: EnvironmentClass;
  declaration?: RealRunDeclaration;
  providerEvidence?: ProviderEvidence;
  realEvidenceRefs?: readonly string[];
  /** REAL-2: runtime-verified subset of realEvidenceRefs (see ProvenanceClaimInput). */
  runtimeObservedEvidence?: { verifiedIds: readonly string[] };
  founderPersonId?: string;
  /** Snapshot for reference; the canonical numbers are always recomputed from state. */
  metricSnapshot?: readonly MetricResult[];
  correctionCount?: number;
  finalOutcome?: string;
  failures?: readonly FailureRecord[];
  notes?: string;
}

/** A logical trajectory: references into canonical state, never a second copy of it. */
export interface TrajectoryView {
  needId: string;
  workspaceId: string;
  projectId?: string;
  sections: {
    need: { id: string; title: string; status: string; originatingEventId?: string };
    requirements: readonly { id: string; description: string; status: string; criticality: string }[];
    intelligenceOps: readonly { op: string; requirementId?: string; eventId: string }[];
    evidence: readonly { id: string; requirementId: string; type: string; provenanceSource: string }[];
    decisions: readonly { id: string; requirementId?: string; status: string; summary: string }[];
    approvals: readonly { id: string; taskCapsuleId?: string; requirementId?: string }[];
    work: readonly { id: string; requirementId: string; owner: string; validity: string }[];
    capsules: readonly { id: string; requirementId: string; workNodeId?: string; owner: string; validity: string }[];
    runs: readonly { id: string; taskCapsuleId: string; workNodeId?: string; status: string; attempt: number; errorClass?: string }[];
    outcomes: readonly { type: string; eventId: string }[];
    corrections: readonly { kind: string; ref: string }[];
    learning: readonly { candidateId: string; targetType: string; sourceStrength: string; scopeLevel: string; status: string }[];
  };
  /** Sections ORBINTU does not persist today — declared, never invented. */
  unavailable: readonly string[];
}

/** Lineage integrity: every Work/capsule/run must trace to a Requirement of THIS Need; nothing may reference another Need's objects. */
export function checkTrajectoryLineage(t: TrajectoryView): { ok: boolean; problems: readonly string[] } {
  const problems: string[] = [];
  const reqIds = new Set(t.sections.requirements.map((r) => r.id));
  const workIds = new Set(t.sections.work.map((w) => w.id));
  const capIds = new Set(t.sections.capsules.map((c) => c.id));
  for (const w of t.sections.work) if (!reqIds.has(w.requirementId)) problems.push(`work ${w.id} does not trace to a Requirement of this Need`);
  for (const c of t.sections.capsules) { if (!reqIds.has(c.requirementId)) problems.push(`capsule ${c.id} does not trace to a Requirement of this Need`); if (c.workNodeId && !workIds.has(c.workNodeId)) problems.push(`capsule ${c.id} references Work outside this trajectory`); }
  for (const r of t.sections.runs) { if (!capIds.has(r.taskCapsuleId)) problems.push(`run ${r.id} references a capsule outside this trajectory`); }
  for (const e of t.sections.evidence) if (!reqIds.has(e.requirementId)) problems.push(`evidence ${e.id} is linked to a Requirement outside this trajectory`);
  return { ok: problems.length === 0, problems };
}

// ------------------------------------------------------------------ report

export interface RealityReportInput {
  run: RealityRunRecord;
  verdict: ProvenanceVerdict;
  reviewStatus: RealityReviewStatus;
  metrics: readonly MetricResult[];
  outcome: string;
  questions?: number;
  humanAttentionEvents?: number;
  failures?: readonly FailureRecord[];
  lineageOk: boolean;
}
const show = (m: MetricResult | undefined): string => (!m ? "MISSING_SIGNAL" : m.status === "VALUE" ? String(m.value) : m.status === "PARTIAL" ? `${m.value ?? m.numerator ?? "?"} (partial: ${m.reason})` : m.status);
/** Developer/founder-readable report for one run; unavailable metrics are printed as such, never filled in. */
export function renderRealityReport(i: RealityReportInput): string {
  const get = (id: string) => i.metrics.find((m) => m.id === id);
  const p = i.run.provenance;
  return [
    "REALITY RUN", `Run: ${i.run.runId}`, `Need: ${i.run.needId}`,
    `Provenance: work=${p.work} semantics=${p.semantics} evidence=${p.evidence} expectations=${p.expectations} (provider mode ${i.run.providerMode}; environment ${i.run.environmentClass})`,
    `Counts as a REAL RUN: ${i.verdict.countsAsRealRun ? "YES" : "NO"}${i.verdict.violations.length ? ` — claim violations: ${i.verdict.violations.join(", ")}` : ""}`,
    `Semantic review: ${i.reviewStatus}`, `Outcome: ${i.outcome}`,
    `Corrections: ${show(get("CORRECTION_COUNT"))}`, `Questions asked: ${i.questions ?? "MISSING_SIGNAL"}`, `Human attention events: ${show(get("HUMAN_ATTENTION_EVENTS"))}`,
    `Wrong-work (mechanical part): ${show(get("WRONG_WORK_RATE"))}`, `Wrong execution: ${show(get("WRONG_EXECUTION_COUNT"))}`, `Authority violations: ${show(get("AUTHORITY_VIOLATION_COUNT"))}`, `False completion: ${show(get("FALSE_COMPLETION_COUNT"))}`,
    `Context misses: ${show(get("CONTEXT_MISS_RATE"))}`, `Context leakage: ${show(get("CONTEXT_LEAKAGE_RATE"))}`,
    `Trajectory lineage: ${i.lineageOk ? "intact" : "BROKEN"}`,
    `Failure classes: ${i.failures && i.failures.length ? i.failures.flatMap((f) => f.layers).join(", ") : "none recorded"}`,
  ].join("\n");
}
