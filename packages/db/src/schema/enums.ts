import { pgEnum } from "drizzle-orm/pg-core";

/**
 * These value lists mirror the enums exported by @orbintu/domain byte for
 * byte. They are duplicated (rather than derived at the type level from
 * Zod) because drizzle's pgEnum needs a literal tuple it can see at
 * compile time. Parity is enforced at runtime by
 * tests/schema-domain-parity.test.ts — if a domain enum changes without
 * this file changing, that test fails.
 */

export const needStatusEnum = pgEnum("need_status", [
  "POSSIBLE",
  "UNDERSTANDING",
  "WAITING_INFORMATION",
  "WAITING_USER",
  "READY_FOR_WORK",
  "EXECUTING",
  "VERIFYING",
  "BLOCKED",
  "COMPLETED",
  "CANCELLED",
]);

export const requirementStatusEnum = pgEnum("requirement_status", [
  "UNKNOWN",
  "UNSATISFIED",
  "PARTIAL",
  "SATISFIED_UNVERIFIED",
  "VERIFIED",
  "BLOCKED",
  "NOT_APPLICABLE",
]);

export const demandTypeEnum = pgEnum("demand_type", [
  "KNOWLEDGE",
  "INFORMATION",
  "JUDGMENT",
  "EXECUTION",
  "AUTHORITY",
  "VERIFICATION",
]);

export const evidenceTypeEnum = pgEnum("evidence_type", [
  "USER_DECLARED",
  "DIRECTLY_OBSERVED",
  "AUTHORITATIVE_STATE",
  "VERIFIED",
  "INFERRED",
  "CONFLICTED",
  "STALE",
  "UNKNOWN",
]);

export const verificationMethodEnum = pgEnum("verification_method", [
  "USER_CONFIRMATION",
  "AUTHORITATIVE_SOURCE_CHECK",
  "SYSTEM_VALIDATION",
  "EXTERNAL_CHECK",
  "REPOSITORY_INSPECTION",
  "INDEPENDENT_REPEAT_CHECK",
]);

export const provenanceSourceEnum = pgEnum("provenance_source", [
  "USER",
  "FILE",
  "SYSTEM",
  "WEB",
  "MODEL",
  "TOOL",
  "NTU",
  "API",
  "OTHER",
]);

export const workOwnerEnum = pgEnum("work_owner", [
  "USER",
  "ORBI",
  "NTU",
  "SHARED",
  "EXTERNAL_HUMAN",
  "EXTERNAL_SYSTEM",
]);

export const ntuEventTypeEnum = pgEnum("ntu_event_type", [
  "STARTED",
  "PROGRESS",
  "OBSERVATION",
  "EVIDENCE_FOUND",
  "REALITY_CHANGED",
  "BLOCKED",
  "AUTHORITY_REQUIRED",
  "USER_DECISION_REQUIRED",
  "TASK_SCOPE_WRONG",
  "COMPLETED",
  "FAILED",
]);

/**
 * DB-only enums: they persist operational concerns the canonical domain
 * package deliberately does not model (a run's lifecycle, a requirement's
 * priority weighting, which table an evidence link points at).
 */

export const ntuRunStatusEnum = pgEnum("ntu_run_status", [
  "STARTED",
  "COMPLETED",
  "FAILED",
  "ABORTED",
]);

export const requirementCriticalityEnum = pgEnum("requirement_criticality", [
  "LOW",
  "NORMAL",
  "HIGH",
  "CRITICAL",
]);

/** DEEPEN-01 — mirrors @orbintu/domain's HypothesisStatusSchema exactly. */
export const hypothesisStatusEnum = pgEnum("hypothesis_status", [
  "ACTIVE",
  "SUPPORTED",
  "CONTRADICTED",
  "INVALIDATED",
  "SUPERSEDED",
]);

/** DEEPEN-01 — mirrors @orbintu/domain's HypothesisSchema.materiality exactly; same real vocabulary as requirementCriticalityEnum and DecisionRelevantUncertainty.consequenceLevel, kept as its own enum rather than shared since Postgres enums can't be safely shared across columns with independently-evolving domains. */
export const hypothesisMaterialityEnum = pgEnum("hypothesis_materiality", [
  "LOW",
  "NORMAL",
  "HIGH",
  "CRITICAL",
]);

export const evidenceSubjectTypeEnum = pgEnum("evidence_subject_type", [
  "NEED",
  "REQUIREMENT",
  "TASK_CAPSULE",
]);

/** First-guess, DB-only — same status as ntu_run_status/requirement_criticality. */
export const resourceKindEnum = pgEnum("resource_kind", ["HUMAN", "SYSTEM", "TOOL", "OTHER"]);

/**
 * Mirror @orbintu/domain's LearningCandidate enums byte for byte, same
 * discipline as need_status/requirement_status/etc — parity enforced by
 * tests/schema-domain-parity.test.ts.
 */
export const learningTargetTypeEnum = pgEnum("learning_target_type", [
  "CAPABILITY_BELIEF",
  "PARTICIPATION_PREFERENCE",
  "WORK_PATTERN",
  "PROJECT_CONVENTION",
  "RESOURCE_TOPOLOGY",
  "INFORMATION_SOURCE_PREFERENCE",
  "SKILL_ADAPTATION",
  "NEED_INTERPRETATION_PATTERN",
  "FIELD_MODEL",
  "TRUTH_TOPOLOGY",
]);

export const learningCandidateStatusEnum = pgEnum("learning_candidate_status", [
  "PROPOSED",
  "TEMPORARY",
  "PROMOTED",
  "REJECTED",
  "SUPERSEDED",
  "STALE",
]);

export const sourceStrengthEnum = pgEnum("source_strength", [
  "EXPLICIT_USER_CORRECTION",
  "EXPLICIT_USER_DECISION",
  "REPEATED_VERIFIED_OUTCOME",
  "REPEATED_OBSERVATION",
  "SINGLE_OBSERVATION",
  "MODEL_INFERENCE",
]);

export const learningScopeLevelEnum = pgEnum("learning_scope_level", ["TASK_NEED", "PROJECT", "FIELD", "USER"]);

/** Mirrors @orbintu/domain's WaitConditionKindSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const waitConditionKindEnum = pgEnum("wait_condition_kind", [
  "INFORMATION",
  "USER_INPUT",
  "AUTHORITY",
  "EXTERNAL_EVENT",
  "TIME",
  "DEPENDENCY",
]);

/** Mirrors @orbintu/domain's DecisionUrgencySchema/DecisionQueueStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const decisionUrgencyEnum = pgEnum("decision_urgency", ["LOW", "NORMAL", "HIGH", "IMMEDIATE"]);
export const decisionQueueStatusEnum = pgEnum("decision_queue_status", ["PENDING", "SURFACED", "BATCHED", "SUPPRESSED", "RESOLVED"]);

/** Mirrors @orbintu/domain's ActionRiskLevelSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const actionRiskLevelEnum = pgEnum("action_risk_level", ["READ_ONLY", "REVERSIBLE_WRITE", "DIFFICULT_TO_REVERSE", "IRREVERSIBLE"]);

/** Mirrors @orbintu/domain's ActionClassSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const actionClassEnum = pgEnum("action_class", [
  "REPOSITORY_EDIT",
  "REPOSITORY_WRITE",
  "EXTERNAL_COMMUNICATION",
  "SPEND",
  "PUBLISH",
  "SYSTEM_CONFIG",
  "OTHER",
]);

/** Mirrors @orbintu/domain's DecisionResponseKindSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const decisionResponseKindEnum = pgEnum("decision_response_kind", ["APPROVE", "REJECT", "MODIFY"]);

/** Mirrors @orbintu/domain's ExecutionGrantStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const executionGrantStatusEnum = pgEnum("execution_grant_status", ["ACTIVE", "CONSUMED", "EXPIRED", "REVOKED"]);

/** Mirrors @orbintu/domain's PolicySourceLevelSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const policySourceLevelEnum = pgEnum("policy_source_level", [
  "HARD_POLICY",
  "EXPLICIT_USER_INSTRUCTION",
  "NEED_CONTRACT",
  "PROJECT_RULE",
  "FIELD_RULE",
  "GLOBAL_PERSONAL_PATTERN",
  "MODEL_INFERENCE",
]);

/** Mirrors @orbintu/domain's PolicyCategorySchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const policyCategoryEnum = pgEnum("policy_category", [
  "IRREVERSIBLE_ACTION",
  "MONEY",
  "PUBLISHING",
  "COMMUNICATION",
  "PRIVACY",
  "AUTONOMY",
  "INTERRUPTION",
  "LEARNING",
  "PROTECTED_DECISION",
  "GENERAL",
]);

/** Mirrors @orbintu/domain's PolicyEffectSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const policyEffectEnum = pgEnum("policy_effect", ["ALLOW", "DENY", "REQUIRE_APPROVAL"]);

/** Mirrors @orbintu/domain's PolicyChangeTypeSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const policyChangeTypeEnum = pgEnum("policy_change_type", ["CREATED", "UPDATED", "DEACTIVATED", "REACTIVATED"]);

/** Mirrors @orbintu/domain's CapabilityKindSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const capabilityKindEnum = pgEnum("capability_kind", [
  "REASONING",
  "CODING",
  "BROWSER",
  "REPOSITORY_READ",
  "REPOSITORY_WRITE",
  "HTTP_RETRIEVAL",
  "VERIFICATION",
  "HUMAN_JUDGMENT",
  "USER_AUTHORITY",
  "OTHER",
]);

/** Mirrors @orbintu/domain's CapabilityAvailabilitySchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const capabilityAvailabilityEnum = pgEnum("capability_availability", ["AVAILABLE", "DEGRADED", "UNAVAILABLE"]);

/** Mirrors @orbintu/domain's ConnectorTypeSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const connectorTypeEnum = pgEnum("connector_type", [
  "GITHUB",
  "GOOGLE_DRIVE",
  "CALENDAR",
  "EMAIL",
  "NOTION",
  "SLACK",
  "DROPBOX",
  "ONEDRIVE",
  "OTHER",
]);

/** Mirrors @orbintu/domain's ConnectorConnectionStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const connectorConnectionStatusEnum = pgEnum("connector_connection_status", ["CONNECTED", "DISCONNECTED", "REVOKED", "ERROR"]);

/** Mirrors @orbintu/domain's GraphNodeTypeSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const graphNodeTypeEnum = pgEnum("graph_node_type", [
  "NEED",
  "REQUIREMENT",
  "PROJECT",
  "RESOURCE",
  "SKILL",
  "CAPABILITY",
  "EVIDENCE",
  "GOAL",
  "RESPONSIBILITY",
  "DECISION",
  "WAIT_CONDITION",
  "WORK_NODE",
  "OUTCOME",
  "WORK_PATTERN",
]);

/** Mirrors @orbintu/domain's GraphRelationSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const graphRelationEnum = pgEnum("graph_relation", [
  "USES",
  "PROVIDES",
  "DEPENDS_ON",
  "BELONGS_TO",
  "GOAL_SUPPORTS",
  "RESPONSIBILITY_CONTAINS",
  "PROJECT_ADVANCES",
  "NEED_SERVES",
  "REQUIREMENT_BELONGS_TO",
  "RESOURCE_RELEVANT_TO",
  "DECISION_GOVERNS",
  "EVIDENCE_SUPPORTS",
  "EVIDENCE_CONTRADICTS",
  "WAIT_BLOCKS",
  "TASK_SATISFIES",
  "OUTCOME_ADVANCES",
  "PATTERN_APPLIES_TO",
]);

/** Mirrors @orbintu/domain's ProviderInvocationFailureClassSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const providerInvocationFailureClassEnum = pgEnum("provider_invocation_failure_class", [
  "NONE",
  "NO_PROVIDER_CONFIGURED",
  "TIMEOUT",
  "BUDGET_EXCEEDED",
  "ALL_PROVIDERS_FAILED",
  "PROVIDER_ERROR",
]);

/** Mirrors @orbintu/domain's ResponsibilityStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const responsibilityStatusEnum = pgEnum("responsibility_status", ["ACTIVE", "PAUSED", "ENDED"]);

/** Mirrors @orbintu/domain's CommitmentStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const commitmentStatusEnum = pgEnum("commitment_status", ["OPEN", "FULFILLED", "BROKEN", "CANCELLED"]);

/** Mirrors @orbintu/domain's OpenLoopStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const openLoopStatusEnum = pgEnum("open_loop_status", ["OPEN", "RESOLVED", "ESCALATED"]);

/** Mirrors @orbintu/domain's FileSensitivitySchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const fileSensitivityEnum = pgEnum("file_sensitivity", ["STANDARD", "SENSITIVE"]);

/** Mirrors @orbintu/domain's ExplorationStatusSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const explorationStatusEnum = pgEnum("exploration_status", ["OPEN", "ARCHIVED"]);

/** INTEL-7: validity of compiled Work against the canonical state it was compiled from. */
export const workValidityEnum = pgEnum("work_validity", ["VALID", "REVALIDATE", "RECOMPILE", "PAUSE", "CANCEL"]);

/** PLATFORM-02: which external authentication provider an `external_identities` link came from. DB/auth-only — no `@orbintu/domain` counterpart (an authentication-provider concept, not a domain one), so deliberately outside schema-domain-parity.test.ts's list. */
export const externalIdentityProviderEnum = pgEnum("external_identity_provider", ["SUPABASE"]);

/**
 * PLATFORM-04: the real, currently-implemented durable job kinds.
 * DB/worker-only — no `@orbintu/domain` counterpart. Deliberately NOT
 * pre-populated with every kind the productionization brief names
 * (`RUN_R`/`RUN_B`/`RUN_I`/`FORM_WORK`/`DISPATCH_NTU`/`VERIFY_NEED`/
 * `WAKE_WAIT`/`ACTIVATE_CONTEXT`) — only kinds with a real, tested
 * handler exist here; a later PR adds a kind the same way POR-13 added
 * `TRUTH_TOPOLOGY` (`ALTER TYPE ... ADD VALUE`, additive, never
 * breaking) once that kind has a real handler to go with it. See
 * `packages/db`'s own AGENTS.md for the full accounting.
 */
export const jobKindEnum = pgEnum("job_kind", ["SIGNAL_INGESTED", "PORTFOLIO_RECONCILE", "NEED_REQUIREMENTS_FORM"]);

/** PLATFORM-04: a durable job's real lifecycle — every transition this repository makes is one of these, never an ad hoc string. */
export const jobStatusEnum = pgEnum("job_status", ["QUEUED", "LEASED", "RUNNING", "WAITING", "RETRY", "COMPLETED", "FAILED", "CANCELLED"]);

/** Mirrors @orbintu/domain's DeviceResourceTypeSchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const deviceResourceTypeEnum = pgEnum("device_resource_type", ["REPOSITORY", "FOLDER", "FILE_SET", "BROWSER", "TERMINAL", "GIT", "IDE", "LOCAL_MODEL", "API_PROVIDER", "APPLICATION", "OTHER"]);

/** BACKEND-04c: an admission's real lifecycle. ACTIVE counts against every dimensional limit until released or its lease expires (checked by query, not a separate state transition — see inference-admissions.ts's own doc comment). RELEASED is the normal, explicit "the call finished" path; EXPIRED is set only by best-effort housekeeping for ledger hygiene, never required for correctness. */
export const inferenceAdmissionStatusEnum = pgEnum("inference_admission_status", ["ACTIVE", "RELEASED", "EXPIRED"]);

/** Mirrors @orbintu/domain's DeviceResourceCloudVisibilitySchema byte for byte — parity enforced by tests/schema-domain-parity.test.ts. */
export const deviceResourceCloudVisibilityEnum = pgEnum("device_resource_cloud_visibility", ["METADATA_ONLY", "SUMMARY_ALLOWED", "CONTENT_ON_DEMAND", "CLOUD_ALLOWED", "NEVER_SEND"]);

/** Mirrors @orbintu/skills' ExternalSkillApprovalStateSchema byte for byte. Not in schema-domain-parity.test.ts's own list (that test only covers @orbintu/domain enums) — parity with @orbintu/skills is enforced by packages/skills' own governance tests exercising the identical string literals this enum declares. */
export const externalSkillApprovalStateEnum = pgEnum("external_skill_approval_state", ["PROPOSED", "UNDER_REVIEW", "APPROVED", "REJECTED", "REVOKED"]);

/** Mirrors @orbintu/skills' ExternalSkillQualityStateSchema byte for byte. */
export const externalSkillQualityStateEnum = pgEnum("external_skill_quality_state", ["UNTESTED", "SCENARIO_TESTED", "FAILURE_TESTED", "VERIFIED"]);

/** Mirrors @orbintu/skills' ExternalSkillSecurityStateSchema byte for byte. */
export const externalSkillSecurityStateEnum = pgEnum("external_skill_security_state", ["UNREVIEWED", "REVIEWED_PASS", "REVIEWED_FAIL"]);
