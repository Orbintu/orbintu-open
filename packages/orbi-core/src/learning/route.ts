import type { LearningScopeLevel, LearningTargetType } from "@orbintu/domain";

/**
 * POR-13 — the fixed, closed vocabulary of real domains verified
 * learning can be routed to. Deliberately mirrors the phase's own list
 * (Person/Field/Project/Skill/Resource/TruthTopology/Capability/
 * WorkPattern) rather than inventing new names — this is a *routing*
 * label, not a new persisted entity or state machine of its own; every
 * domain below resolves to an existing `LearningTargetType` and existing
 * `learning/` module (`field-model.ts`, `capability-belief.ts`,
 * `work-pattern.ts`, `truth-topology.ts`, ...).
 *
 * **PERSON is deliberately not a first-class target of its own.** POR-01's
 * baseline audit found no first-class Person entity anywhere in the
 * repo (`docs/PERSONAL_OPERATING_RUNTIME_BASELINE.md`), and this
 * milestone does not add one — inventing a `PERSON_MODEL` target type
 * with nowhere real to attach would risk exactly the "personality
 * labels" / "learned authority" the phase explicitly forbids. Person-
 * directed learning (how much *this person* wants to participate, at
 * the USER-wide scope) already has a real home: the existing
 * `PARTICIPATION_PREFERENCE` target type. Routing PERSON there is an
 * explicit, documented mapping, not a silent substitution.
 */
export const PERSONAL_LEARNING_DOMAINS = [
  "PERSON",
  "FIELD",
  "PROJECT",
  "SKILL",
  "RESOURCE",
  "TRUTH_TOPOLOGY",
  "CAPABILITY",
  "WORK_PATTERN",
] as const;
export type PersonalLearningDomain = (typeof PERSONAL_LEARNING_DOMAINS)[number];

/**
 * Deterministic domain -> real `LearningTargetType` mapping. No domain
 * here maps to a *new* target type invented for this milestone alone
 * except `TRUTH_TOPOLOGY` (see `truth-topology.ts`) — every other domain
 * routes to a target type that already existed before POR-13, per
 * POR-01's own "do not rebuild concepts that already exist" instruction.
 */
export const LEARNING_DOMAIN_TARGET_TYPE: Readonly<Record<PersonalLearningDomain, LearningTargetType>> = {
  PERSON: "PARTICIPATION_PREFERENCE",
  FIELD: "FIELD_MODEL",
  PROJECT: "PROJECT_CONVENTION",
  SKILL: "SKILL_ADAPTATION",
  RESOURCE: "RESOURCE_TOPOLOGY",
  TRUTH_TOPOLOGY: "TRUTH_TOPOLOGY",
  CAPABILITY: "CAPABILITY_BELIEF",
  WORK_PATTERN: "WORK_PATTERN",
};

/**
 * Domains whose real shape fixes exactly one legal `LearningScopeLevel`
 * — the same fixed-scope discipline `field-model.ts`
 * (`toFieldOperatingModelDraft` always sets `{level: "FIELD"}`) and a
 * PROJECT_CONVENTION's own Project-scoped identity already establish
 * structurally; this table makes that rule checkable, rather than only
 * enforced by each module remembering to hardcode it. Omitted here
 * means "no fixed rule" — CAPABILITY/RESOURCE/TRUTH_TOPOLOGY/
 * WORK_PATTERN beliefs are legitimately useful at more than one scope
 * level (a capability belief about "public speaking" is just as real at
 * FIELD as at USER), exactly as `capability-belief.ts`'s
 * `CapabilityBeliefInput.scope: LearningScope` (fully caller-chosen)
 * already allows.
 */
const FIXED_SCOPE_LEVEL: Readonly<Partial<Record<PersonalLearningDomain, LearningScopeLevel>>> = {
  PERSON: "USER",
  FIELD: "FIELD",
  PROJECT: "PROJECT",
};

export interface LearningRoutingCheck {
  domain: PersonalLearningDomain;
  scopeLevel: LearningScopeLevel;
}

export type LearningRoutingResult = { valid: true } | { valid: false; reason: string };

/**
 * Real, mechanical validation that a proposed (domain, scopeLevel) pair
 * is structurally legal — before a draft is built, not after. This is
 * the one piece POR-13's own per-domain modules did not previously check
 * for themselves (each fixed its own scope internally, but nothing
 * caught a caller trying to route e.g. a Field-model fact through
 * PROJECT scope). Never inspects `proposedChange` content — same "no
 * semantic understanding, only structure" discipline as
 * `checkCorrectionPrecedence`.
 */
export function validateLearningRouting(check: LearningRoutingCheck): LearningRoutingResult {
  const required = FIXED_SCOPE_LEVEL[check.domain];
  if (required && check.scopeLevel !== required) {
    return {
      valid: false,
      reason: `${check.domain} learning must be scoped at ${required}, got ${check.scopeLevel}`,
    };
  }
  return { valid: true };
}

/** Real, mechanical domain -> targetType lookup — the routing decision itself, with no fallback: an unlisted domain is a caller bug, not something to silently default. */
export function routeLearningDomain(domain: PersonalLearningDomain): LearningTargetType {
  return LEARNING_DOMAIN_TARGET_TYPE[domain];
}
