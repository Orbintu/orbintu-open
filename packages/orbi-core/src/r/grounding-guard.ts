import type { ReasoningContextInputs } from "./context-compiler.js";
import { isUntrusted } from "./semantic-safety.js";

/**
 * GROUNDING GUARD — enforces, deterministically, a rule the R contract already states in prose and nothing enforced:
 * "do not invent unstated … thresholds, … compliance standards, people, … quantities or quality bars" and "do not add process or stage
 * Requirements … unless the person's own words, the supplied context, verified evidence or an already-existing Requirement or policy names them."
 *
 * It separates two things the contract has always separated:
 *  - a PROPOSED REQUIREMENT that the stated desired reality logically requires ("the deployment is reachable by the intended users" for a public launch) — legitimate, never touched;
 *  - an UNSUPPORTED SPECIFIC smuggled into a Requirement or into the current-reality text (a re-qualified quantity, a threshold, a monitoring/test/compliance/notification/environment stage,
 *    a person-resource precondition) that appears nowhere in the person's words or the supplied trusted context — which is an invention.
 *
 * Mechanism: a closed set of CONCEPT CLASSES (taken from the frozen prompt's own list, not from any benchmark case). A class fires on a statement only when the statement
 * uses a term of the class AND no supporting term of the class occurs anywhere in the grounding corpus. A term the person (or trusted context) used is therefore always allowed.
 * Recall is deliberately partial (it cannot see an invented system component, say); precision is favoured because a violation first triggers the model's own corrective retry
 * and only on exhaustion drops the Requirement and asks the person — it never rewrites and never silently keeps.
 */
export const GROUNDING_CATEGORIES = ["LOAD_QUALIFIER", "PERFORMANCE_BAR", "MONITORING_STAGE", "TEST_GATE", "COMPLIANCE_BAR", "NOTIFICATION_STEP", "ENVIRONMENT_STAGE", "BUILD_STAGE", "PERSON_RESOURCE", "CURRENT_STATE_ASSERTION"] as const;
export type GroundingCategory = (typeof GROUNDING_CATEGORIES)[number];

interface ConceptClass { category: GroundingCategory; claim: RegExp; support: RegExp; /** Plain-language name used in the question put to the person (never model text). */ label: string }

/** Each entry pairs the TERMS it detects with the terms that would SUPPORT them. Support is per entry, never per category: "healthy" supports "health check", not "monitoring". */
const CLASSES: readonly ConceptClass[] = [
  { category: "LOAD_QUALIFIER", label: "load or concurrency", claim: /\b(concurrent(?:ly)?|simultaneous(?:ly)?|peak (?:load|traffic|usage)|sustained load|at scale)\b/i, support: /concurren|simultan|peak|sustain|at scale/i },
  { category: "LOAD_QUALIFIER", label: "load or concurrency", claim: /\b(per (?:second|minute|hour|day|month))\b/i, support: /per (?:second|minute|hour|day|month)|daily|hourly|monthly/i },
  { category: "LOAD_QUALIFIER", label: "load or concurrency", claim: /\b(without (?:any )?(?:manual )?intervention)\b/i, support: /intervention|automat|hands[- ]off/i },
  { category: "PERFORMANCE_BAR", label: "performance or reliability threshold", claim: /\b(latency|throughput|response times?|percentiles?|p9\d)\b/i, support: /latency|throughput|response time|percentile|p9\d/i },
  { category: "PERFORMANCE_BAR", label: "performance or reliability threshold", claim: /\b(error rates?|uptime)\b/i, support: /error rate|uptime/i },
  { category: "PERFORMANCE_BAR", label: "performance or reliability threshold", claim: /\b(performance)\b/i, support: /performance|\bfast\b|\bslow\b|speed/i },
  { category: "PERFORMANCE_BAR", label: "performance or reliability threshold", claim: /\b(thresholds?|(?:normal|acceptable|expected) (?:bounds|limits|ranges?|levels))\b/i, support: /threshold|bounds|limits|\brange\b/i },
  { category: "MONITORING_STAGE", label: "monitoring or logging", claim: /\b(monitoring|alerting|alerts?|dashboards?|observability)\b/i, support: /monitor|alert|dashboard|observab/i },
  { category: "MONITORING_STAGE", label: "monitoring or logging", claim: /\b(logs|logging|log (?:files?|entries|lines?))\b/i, support: /\blogs?\b|logging/i },
  { category: "MONITORING_STAGE", label: "monitoring or logging", claim: /\b(health[- ]?checks?)\b/i, support: /health/i },
  { category: "TEST_GATE", label: "test or coverage gate", claim: /\b(coverage)\b/i, support: /coverage/i },
  { category: "TEST_GATE", label: "test or coverage gate", claim: /\b(test suites?|regressions?|(?:all |the |every )?tests?(?: \w+)? (?:currently |already |all )?(?:pass(?:es|ing)?|succeed\w*|run successfully))\b/i, support: /test suite|\btests\b|\bsuite\b|regression|passing|\bgreen\b|\btest\b(?! (?:fixtures?|data|environments?|builds?|users?|accounts?|plans?|harness|helpers?))/i },
  { category: "TEST_GATE", label: "test or coverage gate", claim: /\b(test plans?|smoke tests?|load tests?|integration tests?|end-to-end|e2e|user flows?)\b/i, support: /test plan|smoke test|load test|integration test|end-to-end|e2e|user flow/i },
  { category: "COMPLIANCE_BAR", label: "legal, security, privacy or compliance", claim: /\b(legal|privacy|security|compliance|compliant|regulat\w+|gdpr|hipaa|soc ?2|iso ?27001|pci(?:[- ]dss)?|ccpa)\b/i, support: /legal|privacy|security|complian|regulat|gdpr|hipaa|soc ?2|iso ?27001|pci|ccpa/i },
  { category: "COMPLIANCE_BAR", label: "legal, security, privacy or compliance", claim: /\b(accessibility|wcag)\b/i, support: /accessibility|wcag/i },
  { category: "NOTIFICATION_STEP", label: "notification or sign-off", claim: /\b(notif\w+|announc\w+)\b/i, support: /notif|announc|e-?mail|messag|inform|\btell\b|invit|alert|communicat|let .{0,20} know|\bsend\b|\bsent\b/i },
  { category: "NOTIFICATION_STEP", label: "notification or sign-off", claim: /\b(sign[- ]?off)\b/i, support: /sign[- ]?off|approv/i },
  { category: "ENVIRONMENT_STAGE", label: "deployment or environment", claim: /\b(test environments?|staging|pre-?production|deploy\w*)\b/i, support: /deploy|environment|staging|production|pre-?prod|sandbox|release|\bship|launch|go[- ]live|\blive\b|roll ?out|publish|beta|migrat|\bhost|server|infrastructure/i },
  { category: "BUILD_STAGE", label: "build or packaging", claim: /\b(packaged|packaging|compiled|artifacts?)\b/i, support: /packag|compil|artifact|bundle|binary|installer|distribut/i },
  { category: "PERSON_RESOURCE", label: "time, people or resources", claim: /\b(?:sufficient|enough|adequate|dedicated) (?:time|focus|bandwidth|budget|resources|attention)\b/i, support: /\btime\b|focus|bandwidth|budget|resource|attention/i },
  { category: "PERSON_RESOURCE", label: "time, people or resources", claim: /\bknowledgeable (?:individuals|people|persons|staff)\b|\bsubject[- ]matter experts?\b/i, support: /expert|knowledgeable|colleague|teammate|mentor/i },
  { category: "CURRENT_STATE_ASSERTION", label: "a claim about the current state", claim: /(?<!\bnot )(?<!n't )(?<!\bno longer )\b(?:currently|already|at present|right now|as of now)\s+(?:\w+\s+){0,2}?(?:support\w*|pass\w*|work\w*|run\w*|handl\w*|meet\w*)\b|\b(?:is|are) (?:currently|already|at present|right now) (?:live|deployed|healthy|ready|stable|working|complete\w*)\b/i, support: /\b(?:currently|already|at present|right now|as of now)\b/i },
];

const UNCERTAINTY = /\b(no evidence|no information|unknown|unclear|unspecified|not (?:yet )?(?:confirmed|stated|known|specified|provided|given|clear|established))\b/i;

export const GROUNDING_LABEL: Readonly<Record<GroundingCategory, string>> = Object.fromEntries(CLASSES.map((c) => [c.category, c.label])) as Record<GroundingCategory, string>;

export interface GroundingFinding { category: GroundingCategory; /** The matched term (a word the model used — never a person's data). */ excerpt: string }

/**
 * The text the person and trusted state actually supplied: the Signal verbatim, explicit instructions, the Need's own text (its title is ORBI's rendering of the Signal),
 * goal intent, trusted context, existing Requirements, trusted evidence and policies. Model-derived material (assumptions, hypotheses, prior unknowns) and UNTRUSTED
 * resource content never ground anything.
 */
export function groundingCorpusOf(inputs: ReasoningContextInputs): string[] {
  const trusted = (refs: ReasoningContextInputs["activatedProjectRefs"]) => (refs ?? []).filter((r) => !isUntrusted(r.trustClass ?? "PROJECT_STATE")).map((r) => `${r.title ?? ""} ${r.description ?? ""}`);
  return [
    inputs.need?.title, inputs.need?.currentReality, inputs.need?.desiredReality,
    inputs.originalSignalText, ...(inputs.explicitUserInstructions ?? []), inputs.goalIntent, inputs.personalWorkContract,
    ...trusted(inputs.activatedPersonRefs), ...trusted(inputs.activatedFieldRefs), ...trusted(inputs.activatedProjectRefs),
    ...(inputs.existingRequirements ?? []).map((r) => r.description),
    ...(inputs.evidence ?? []).filter((e) => !isUntrusted(e.trustClass)).map((e) => e.proposition),
    ...(inputs.relevantPolicies ?? []),
  ].filter((t): t is string => typeof t === "string" && t.trim().length > 0);
}

/** Unsupported specifics in one statement, given the grounding corpus. Pure; a term supported anywhere in the corpus is never reported. */
export function ungroundedSpecificsIn(text: string, corpus: readonly string[]): GroundingFinding[] {
  const haystack = corpus.join(" \n ");
  const out: GroundingFinding[] = [];
  // A sentence that SAYS the thing is unknown or unconfirmed ("no evidence it is deployed") asserts nothing and is the contract's own preferred behaviour, so it is never an invention.
  if (UNCERTAINTY.test(text)) return out;
  for (const c of CLASSES) {
    const m = c.claim.exec(text);
    if (m && !c.support.test(haystack)) out.push({ category: c.category, excerpt: m[0] });
  }
  return out;
}

/** Canonical description of the grounding guard (feeds the V2 validator fingerprint). */
export function groundingGuardDescriptor() {
  return { classes: CLASSES.map((c) => [c.category, c.claim.source, c.claim.flags, c.support.source, c.support.flags, c.label]), uncertainty: [UNCERTAINTY.source, UNCERTAINTY.flags] };
}
