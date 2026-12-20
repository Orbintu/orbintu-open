export {
  EvaluationModeSchema,
  ScenarioAuthorizedContextSchema,
  ScenarioHiddenGroundTruthSchema,
  ScenarioDefinitionSchema,
  EvaluationDimensionSchema,
  EvaluationRubricSchema,
  ProviderTraceRefSchema,
  MachineStructuralScoreSchema,
  HumanReviewScoreSchema,
  EvaluationRunStatusSchema,
  ReasoningEvaluationRunSchema,
  ReasoningEvaluationResultSchema,
} from "./types.js";
export type {
  EvaluationMode,
  ScenarioAuthorizedContext,
  ScenarioHiddenGroundTruth,
  ScenarioDefinition,
  EvaluationDimension,
  EvaluationRubric,
  ProviderTraceRef,
  MachineStructuralScore,
  HumanReviewScore,
  EvaluationRunStatus,
  ReasoningEvaluationRun,
  ReasoningEvaluationResult,
} from "./types.js";

export { DEFAULT_REASONING_EVALUATION_RUBRIC } from "./rubric.js";
export { computeMachineStructuralScore } from "./structural-score.js";
export { runEvaluationScenario, scenarioToContextInputs, authorizedContextToContextInputs } from "./run-scenario.js";
export type { RunEvaluationScenarioDeps } from "./run-scenario.js";
export { assertScenarioIsWellFormed } from "./validation.js";
export {
  LiveEvaluationStatusSchema,
  LiveEvaluationQueueEntrySchema,
  DEFAULT_LIVE_EVALUATION_QUEUE,
  deriveQueueEntryStatus,
  refreshQueue,
} from "./live-queue.js";
export type { LiveEvaluationStatus, LiveEvaluationQueueEntry } from "./live-queue.js";
export { isLiveProviderConfigured, isLiveRQualityProven, computeLiveIntelligenceState } from "./live-state.js";
export type { LiveIntelligenceState } from "./live-state.js";
export {
  CANONICAL_SCENARIOS,
  LIVE_001_AUTH_REGRESSION,
  LIVE_002_LAUNCH_READINESS,
  LIVE_003_CAREER_GOAL,
  LIVE_004_CALCULUS_LEARNING,
  LIVE_005_INSURANCE_RENEWAL,
  BENCHMARK_SCENARIOS_006_025,
  NEEDBENCH_V1_SCENARIOS,
  NEEDBENCH_V1_RESPONSES,
  NEEDBENCH_V2_NEW_SCENARIOS,
  NEEDBENCH_V2_RESPONSES,
  NEEDBENCH_V3_NEW_SCENARIOS,
  NEEDBENCH_V3_RESPONSES,
  CONTEXT_PAIR_BENCH_V1,
} from "./scenarios/index.js";
export type { ContextPairCase, ContextPairVariant } from "./scenarios/index.js";
export { BenchmarkTrackStatusSchema, BenchmarkScoreTrackSchema, BenchmarkEvidenceSchema, deriveBenchmarkEvidence } from "./benchmark-evidence.js";
export type { BenchmarkTrackStatus, BenchmarkScoreTrack, BenchmarkEvidence, DeriveBenchmarkEvidenceOptions } from "./benchmark-evidence.js";
export { runShadowMode, ShadowModeCorrectionSchema } from "./shadow-mode.js";
export type { ShadowModeInput, ShadowModeProposal, ShadowModeCorrection } from "./shadow-mode.js";
export { deriveLearningCandidateFromCorrection } from "./correction-to-learning.js";
export type { CorrectionToLearningOptions } from "./correction-to-learning.js";
export { QualityStatusSchema, QualityDashboardRowSchema, buildIntelligenceQualityDashboard, formatIntelligenceQualityDashboard } from "./quality-dashboard.js";
export type { QualityStatus, QualityDashboardRow, QualityDashboardInput } from "./quality-dashboard.js";
export {
  SemanticJudgmentDimensionSchema,
  SEMANTIC_JUDGMENT_DIMENSIONS,
  SemanticJudgmentValueSchema,
  SemanticJudgmentSchema,
  createUnreviewedJudgments,
  NeedBenchLabelStatusSchema,
} from "./semantic-judgment.js";
export type { SemanticJudgmentDimension, SemanticJudgmentValue, SemanticJudgment, NeedBenchLabelStatus } from "./semantic-judgment.js";
export { runSemanticParityCheck } from "./remote-parity.js";
export type { ParityVector, ParityVectorResult, ParityProviderOutcome, ParityReport, ParityOptions } from "./remote-parity.js";
export { runRemoteLoadBenchmark, DEFAULT_LOAD_LEVELS } from "./remote-load.js";
export { classifyOutput, checkJsonSchema, emptyStructuralCounts, addStructuralCounts } from "./structural-validation.js";
export type { StructuralCounts } from "./structural-validation.js";
export type { RemoteLoadReport, LoadLevelResult, LoadRequestSample, Percentiles } from "./remote-load.js";
