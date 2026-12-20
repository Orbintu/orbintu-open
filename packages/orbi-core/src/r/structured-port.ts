import {
  AllProvidersFailedError,
  BudgetExceededError,
  createIntelligenceCapability,
  NoProviderConfiguredError,
  ReasoningTimeoutError,
  classifyProviderFailure,
  type ProviderFailureKind,
  type ReasoningProvider,
  type ReasoningUsage,
} from "@orbintu/model-gateway";
import type { SupplierProvenance } from "@orbintu/model-gateway";
import type { ProviderInvocationRepository } from "@orbintu/db";
import type { ProviderInvocationFailureClass } from "@orbintu/domain";
import { classifyReasoningFailure, recordProviderInvocation } from "../provider-invocation-recorder.js";
import type { RBIPort, RBIProposal } from "../o-control/ports.js";
import { groundingCorpusOf } from "./grounding-guard.js";
import { checkRealityContract, correctionFor, enforceRealityContract, hasViolations, schemaCorrectionReason, semanticCorrectionReasons, type CorrectionCategory, type CorrectionReason, type RealityContractFinding, type RealityContractViolations } from "./reality-contract.js";
import { compileReasoningContext, type ReasoningContextInputs } from "./context-compiler.js";
import { applyContextFirewall, guardedSiblings, isUntrusted, supportSetsFromContext, validateProposal, type ContextManifest, type ContextScope, type ProposalValidation } from "./semantic-safety.js";
import { zodToJsonSchema } from "./json-schema.js";
import { UnderstandingSchema, UnknownSchema, type Understanding } from "./types.js";

/**
 * INT-03 (Real R Prompt/Protocol Compiler): the real structured
 * counterpart to `port.ts`'s `createReasoningPort` — additive, not a
 * replacement. `createReasoningPort` still exists exactly as before for
 * every caller with no real bounded content to reason about (most
 * tests, and any future caller that genuinely has nothing yet); this
 * port is for a real caller that has real Need/Requirement/Evidence/
 * Hypothesis content and wants R to actually reason about it, not a
 * control-state label.
 *
 * `getContextInputs` is a function, not a bound value, deliberately:
 * the same port instance can be reused across a recursive R→B→I→R
 * cycle (INT-13) with each call seeing whatever is genuinely current
 * at call time (fresh Evidence, revised Hypotheses) — never a stale
 * snapshot taken once at construction.
 */
export interface CreateStructuredReasoningPortDeps {
  /**
   * BACKEND-05: how the reality contract (Requirements are reality conditions; authority is never assumed) is applied.
   * `ENFORCE` (default — every production path): corrective retry, then the fail-safe. `OBSERVE`: record the raw
   * answer's violations only — for harnesses that GRADE a model's own competence, which must see its defects, not a
   * cleaned-up version of them.
   */
  realityContract?: "ENFORCE" | "OBSERVE";
  getContextInputs: () => ReasoningContextInputs | Promise<ReasoningContextInputs>;
  providerInvocations?: Pick<ProviderInvocationRepository, "create">;
  traceId?: string;
  needRef?: string;
  /** BACKEND-04c (Phase 3B) closure: tenant attribution for the real `provider_invocations` row this call records. Resolved by the caller (the Need's own `workspaceId`, and the workspace owner's `userId` where known) — never looked up here. Omitted = the exact prior (unattributed, NULL) behavior. */
  workspaceId?: string;
  userId?: string | null;
  /** Real, bounded retry budget for a malformed/invalid structured response — "retry safely when appropriate," never unbounded. Default 1 (one real retry, then an honest failure). */
  maxStructuredRetries?: number;
  /** REAL-1, optional: receives an append-only diagnostic record of EVERY provider attempt (valid, invalid, failed). Never mutates ORBI state. */
  onTrace?: (trace: RInvocationTrace) => void | Promise<void>;
  /**
   * SOV-0B: the semantic safety envelope. When supplied, the Project boundary is enforced BEFORE the model (context firewall + manifest) and every proposal is
   * validated AFTER it (deterministic proposal validator) before it can reach a reducer. Omitted = the exact previous behavior.
   */
  safety?: ContextScope & { /** Text the firewall excluded is remembered only to notice the model repeating it. */ recordExcluded?: boolean };
}

/**
 * BOUNDED correction: initial answer → correction 1 → correction 2 → STOP. Never an open-ended loop. A schema failure that survives the last attempt ends in an explicit
 * governed failure (`payload.failure`, nothing mutated, nothing fabricated); a semantic violation that survives it gets the deterministic fail-safe (every change recorded).
 */
export const DEFAULT_MAX_STRUCTURED_RETRIES = 2;
/** The canonical R contract as JSON Schema (derived from the same zod schema the reply is validated with). */
const UNDERSTANDING_JSON_SCHEMA = zodToJsonSchema(UnderstandingSchema);

/**
 * Exported (not module-private) so a caller building real prompts
 * outside this port — e.g. an evaluation harness computing the exact
 * real prompt text `compileReasoningContext` would produce for a real
 * scenario — never has to duplicate this description and risk it
 * drifting out of sync with what `run()` below actually sends.
 */
export const REQUESTED_OUTPUT_DESCRIPTION = [
  "Respond with a single JSON object matching this shape (no prose, no markdown fences):",
  '{"kind":"UNDERSTANDING","summary":string,"needInterpretation"?:{"kind":"NEED_INTERPRETATION","currentRealityInterpretation":string,"desiredRealityInterpretation":string,"confidence"?:number},' +
    '"hypotheses":[{"kind":"HYPOTHESIS","statement":string,"confidence":number(0-1),"rationale"?:string}],' +
    '"assumptions":[{"kind":"ASSUMPTION","statement":string,"acceptedBecause"?:string}],' +
    '"unknowns":[{"kind":"UNKNOWN","question":string,"reason"?:string}],' +
    '"requirementProposals":[{"kind":"REQUIREMENT_PROPOSAL","description":string,"rationale"?:string,"confidence"?:number}],' +
    '"causalLinks":[{"kind":"CAUSAL_LINK","cause":string,"effect":string,"confidence":number}],' +
    '"decisionRelevantUncertainties":[{"kind":"DECISION_RELEVANT_UNCERTAINTY","statement":string,"blocksDecision":string,"consequenceLevel":"LOW"|"NORMAL"|"HIGH"|"CRITICAL"}],' +
    '"informationQuestions":[{"kind":"INFORMATION_QUESTION","question":string,"whyNeeded":string}],' +
    '"demandProposals":[{"kind":"DEMAND_PROPOSAL","demandType":"KNOWLEDGE"|"INFORMATION"|"JUDGMENT"|"EXECUTION"|"AUTHORITY"|"VERIFICATION","description":string,"rationale"?:string}],' +
  "demandType meanings, so coverage is judged correctly — pick the ONE that actually fits: KNOWLEDGE = a private fact only the person themselves has or decides (their own preference, a personal detail, something that lives in their head) \u2014 only they can ever supply it. INFORMATION = an EXTERNAL, potentially fetchable fact that is NOT private to the person \u2014 news, the weather, a stock price, a build status, documentation, anything a source or tool could look up \u2014 even when no such source is connected right now, this stays INFORMATION, never KNOWLEDGE, and never becomes the person's job just because nothing can fetch it yet. JUDGMENT = a preference or a call only the person should make. EXECUTION = an action a capability performs. AUTHORITY = a permission only the person can grant. VERIFICATION = confirming something is actually true.",
    '"participationIntents":[{"kind":"PARTICIPATION_INTENT","capability":string,"intent":"LEARN"|"PARTICIPATE"|"DELEGATE","quote"?:string(the person\'s OWN words, copied exactly from their request),"span"?:{"signal":int(0 = the original request, 1.. = later instructions in order),"start":int,"end":int}(character range of those words)}]}',
  "participationIntents is normally an empty array []. Only report a participationIntent when the person explicitly said how they want to take part (learn it themselves, do it themselves, or hand it over); never infer one, and never invent a quote. Its \"intent\" must be exactly LEARN, PARTICIPATE or DELEGATE (never EXECUTION or any other demandType). Give the exact quote or the exact source span; a paraphrase is not accepted.",
  "Every array may be empty. Preserve competing hypotheses rather than collapsing to one. Prefer an explicit unknown over a confident guess.",
  "requirementProposals are CONDITIONS OF REALITY that can be checked, never tasks or actions. Write what must be TRUE, starting with its subject — e.g. \"The renewal payment has been made.\" (not \"Pay the renewal.\"), \"The attendees have received the schedule.\" (not \"Send the schedule.\"), \"The venue for the event is decided.\" (not \"Decide the venue.\"). A Requirement states what must become true; it never asserts that something is already true, and it never adds a word the person did not use to approve, permit or authorise anything. How to make it true is decided later, never here.",
  "Form the completion conditions that are justified by the person's stated desired reality and the known context. Do not invent unstated implementation details, thresholds, policies, technologies, compliance standards, people, dates, quantities or quality bars. When a necessary completion condition is clear but one of its details is unknown, keep the requirementProposal at the justified level of abstraction (for example \"The API is reachable by the five testers.\") and put the missing detail in unknowns or informationQuestions. Do not return an empty requirementProposals array for an active, unsatisfied Need merely because details are unknown; if you truly cannot state even one justified condition, say what is unknown in unknowns and informationQuestions instead of returning nothing.",
  "Do not add process or stage Requirements \u2014 quality gates, test plans, deployment or test environments, monitoring, compliance or review stages, performance thresholds, notification or sign-off steps \u2014 unless the person's own words, the supplied context, verified evidence or an already-existing Requirement or policy names them. Form the REAL completion condition at the highest justified level of abstraction, and ask about the missing detail instead of inventing a stage for it. Example: for \"Get the hall ready for Friday's meeting.\" the right Requirement is \"The hall is open and usable for the meeting.\" with the unknown \"Which room layout is wanted?\"; wrong is \"The hall passes a fire-safety inspection.\", and equally wrong is returning no Requirement at all.",
  "Necessity and anchoring: a Requirement is legitimate only if, were it false, the person's stated desired reality would still not hold; it must be logically required by that outcome itself, not by the means, tools, people or steps that might reach it, and not by a quality bar the person did not ask for. A condition the outcome logically requires is legitimate even though the person never said it; a condition that merely sounds like good practice is not — raise it as an unknown or information question instead. State the outcome the person named; do not substitute the enablers of it.",
  "Preserve the person's own terms and quantities exactly. When the person gives a quantity, scope or qualifier, restate it as given; do not narrow, widen or re-qualify it (for example never add words such as concurrent, simultaneous, per day or without manual intervention to a number the person gave), and where the person is vague stay at their level of vagueness and ask. Do not add dimensions the person did not name — legal, privacy or security duties, accessibility, performance, reliability, monitoring, testing — unless their words or the supplied context name them or the outcome cannot logically hold without them.",
  "Anything you are assuming rather than reading from the person's words or the supplied context belongs in assumptions or unknowns, never in a Requirement or in currentRealityInterpretation as if it were established.",
  "currentRealityInterpretation states only what the person's own words or the supplied context say; keep what you infer apart from it (say that it is inferred) and put what is unknown in unknowns. Never turn a generic expectation into a fact: do not assert the state of a system, a number, a threshold, a rate limit, a compliance regime or named regulation, a signed agreement, a deadline or a quantity unless it was stated.",
  "Never assume permission. If what the person wants involves an action only they may permit — a production change, sending messages to people outside the conversation, spending money, publishing, deleting, or moving people's data — add a demandProposals entry with demandType \"AUTHORITY\" stating exactly what they must permit, and treat whether they have permitted it as unknown. Saying they asked for the outcome is not the same as granting permission for the action.",
];

/** REAL-1: thrown when a (live) provider FAILS (auth, rate limit, 5xx, network, timeout, budget). Nothing was mutated; the caller may retry later. Carries a vendor-independent kind, never a credential. */
export class RProviderFailure extends Error {
  constructor(public readonly kind: ProviderFailureKind, message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "RProviderFailure";
  }
}

/** REAL-1: what one provider attempt produced, for append-only evaluation records. Only a VALID attempt carries the structured proposal; provider prose is never stored. */
export interface RInvocationTrace {
  needRef?: string;
  providerName: string;
  model?: string;
  requestId?: string;
  finishReason?: string;
  /** CLOUD-MODEL-02: the provider's own credential-free supplier provenance for this attempt (e.g. remote worker id, served model, fallback), when it reports one. Diagnostic only. */
  providerProvenance?: SupplierProvenance;
  attempt: number;
  outcome: "VALID" | "INVALID_OUTPUT" | "PROVIDER_FAILURE" | "NO_PROVIDER";
  failureKind?: ProviderFailureKind | "INVALID_OUTPUT";
  validationError?: string;
  /** Why THIS attempt was sent back for correction (closed vocabulary — no content). Present only on an attempt that will be / was corrected. */
  correction?: { attempt: number; reasons: readonly CorrectionReason[]; category: CorrectionCategory; /** true when another attempt follows; false when the retry budget is spent. */ retrying: boolean };
  /** On the final attempt: how many corrections this answer needed (0 = right first time). A required correction is never hidden. */
  correctionsUsed?: number;
  /** BACKEND-05: what the reality-contract fail-safe changed after corrective retries were exhausted (dropped action-form Requirements, added AUTHORITY demand). */
  realityContractFindings?: readonly RealityContractFinding[];
  /** BACKEND-05, OBSERVE mode only: the violations the model's raw answer had — recorded, never corrected. */
  realityContractObservations?: RealityContractViolations;
  usage?: ReasoningUsage;
  costEstimate?: number;
  latencyMs: number;
  promptLength: number;
  providerInvocationId?: string;
  /** Which context references were actually handed to R (ids/titles only, never their content). */
  contextRefs: readonly { ref: string; title?: string }[];
  proposal?: Understanding;
  /** SOV-0B: what the model was given (ids, types, Projects, trust classes and reasons — never content) and what the validator did with its answer. */
  contextManifest?: ContextManifest;
  validation?: Pick<ProposalValidation, "findings" | "metrics">;
}

/**
 * The real structured reasoning port. Compiles real, minimum-sufficient
 * context (`compileReasoningContext`), sends it through model-gateway's
 * real `IntelligenceCapabilityProvider` boundary (`capabilityClass:
 * "semantic_reasoning"`), and validates the response against the real
 * `UnderstandingSchema` — never a hand-wrapped bare-summary fallback
 * the way `createReasoningPort` uses for free text, since this port
 * only ever accepts genuinely structured, schema-valid output.
 *
 * On invalid/malformed output: retries once (by default) with the real
 * parse/validation error appended to the prompt as a real correction
 * instruction — never fabricates a result. If retries are exhausted,
 * returns an honest, non-authoritative `Unknown`-wrapped proposal marked
 * `payload.failure` (REAL-1: callers must NOT treat it as "R processed
 * the current state"). On a provider FAILURE it records the diagnostic
 * trace and throws `RProviderFailure`. Never mutates any canonical state.
 */
export function createStructuredReasoningPort(provider: ReasoningProvider, deps: CreateStructuredReasoningPortDeps): RBIPort {
  const capability = createIntelligenceCapability(provider);
  const maxRetries = deps.maxStructuredRetries ?? DEFAULT_MAX_STRUCTURED_RETRIES;

  async function recordInvocation(promptLength: number, startedAt: number, outcome: { succeeded: boolean; failureClass: ProviderInvocationFailureClass; costEstimate?: number; metadata?: { model?: string; routing?: unknown }; retryCount?: number }): Promise<string | undefined> {
    return recordProviderInvocation(
      { sink: deps.providerInvocations, purpose: "REQUIREMENT_FORMATION", traceId: deps.traceId, needRef: deps.needRef, workspaceId: deps.workspaceId, userId: deps.userId },
      provider,
      { promptLength, startedAt, succeeded: outcome.succeeded, failureClass: outcome.failureClass, costEstimate: outcome.costEstimate, retryCount: outcome.retryCount, metadata: outcome.metadata as never },
    );
  }

  function honestUnknown(reason: string, failure: { kind: ProviderFailureKind | "INVALID_OUTPUT" }): RBIProposal {
    const unknown = UnknownSchema.parse({
      kind: "UNKNOWN",
      question: "what R should conclude given the compiled reasoning context",
      reason,
    });
    return { summary: reason, payload: { artifact: unknown, authoritative: false, failure: { kind: failure.kind, reason } } };
  }

  return {
    async run(): Promise<RBIProposal> {
      let inputs;
      try {
        inputs = await deps.getContextInputs();
      } catch (error) {
        if (error instanceof NoProviderConfiguredError) throw error;
        return honestUnknown(`failed to compile reasoning context: ${error instanceof Error ? error.message : String(error)}`, { kind: "UNKNOWN" });
      }

      // SOV-0B: Project boundary BEFORE the model.
      let manifest: ContextManifest | undefined; const originalInputs = inputs;
      if (deps.safety) { const fw = applyContextFirewall(inputs, deps.safety); inputs = fw.inputs; manifest = fw.manifest; }
      let compiled = compileReasoningContext(inputs, REQUESTED_OUTPUT_DESCRIPTION);
      let lastError: string | undefined;
      const contextRefs = (inputs.activatedProjectRefs ?? []).map((r) => ({ ref: r.ref, title: r.title }));
      const trace = async (t: Omit<RInvocationTrace, "needRef" | "providerName" | "contextRefs">) => { await deps.onTrace?.({ needRef: deps.needRef, providerName: provider.name, contextRefs, ...t }); };

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const prompt = lastError
          ? `${compiled.toPrompt()}\n\n## CORRECTION_NEEDED\n- Your previous response was invalid: ${lastError}\n- Respond again with ONLY the corrected JSON object, matching REQUESTED_OUTPUT exactly.`
          : compiled.toPrompt();
        const startedAt = Date.now();

        let response;
        try {
          response = await capability.run<Understanding>({
            capabilityClass: "semantic_reasoning",
            purpose: "Interpret the Need and propose Requirements/hypotheses/uncertainty",
            schema: UnderstandingSchema,
            prompt,
            responseSchema: { name: "UNDERSTANDING", schema: UNDERSTANDING_JSON_SCHEMA },
            ...(deps.traceId ? { traceId: deps.traceId } : {}),
          });
        } catch (error) {
          const kind = classifyProviderFailure(error);
          const providerInvocationId = await recordInvocation(prompt.length, startedAt, { succeeded: false, failureClass: classifyReasoningFailure(error), retryCount: attempt });
          await trace({ attempt, outcome: kind === "NO_PROVIDER" ? "NO_PROVIDER" : "PROVIDER_FAILURE", failureKind: kind, latencyMs: Date.now() - startedAt, promptLength: prompt.length, providerInvocationId });
          if (error instanceof NoProviderConfiguredError) {
            return honestUnknown("NO_PROVIDER_CONFIGURED", { kind: "NO_PROVIDER" });
          }
          throw new RProviderFailure(kind, `provider call failed (${kind})`, error);
        }

        const meta = response.modelMetadata as { model?: string; requestId?: string; provenance?: SupplierProvenance; routing?: unknown } | undefined;
        if (response.validation.valid) {
          const providerInvocationId = await recordInvocation(prompt.length, startedAt, { succeeded: true, failureClass: "NONE", costEstimate: response.costEstimate, metadata: meta, retryCount: attempt });
          const modelProposal = response.structuredProposal!;
          // BACKEND-05: Requirements are reality conditions and authority is never assumed. A violation first goes back to the
          // model through the SAME corrective retry as a schema error; only the last attempt gets the deterministic fail-safe.
          // The caller states this Need has no Requirements yet (initial formation) AND it is not deliberately waiting on something external: a WAITING_* / BLOCKED Need
          // can legitimately have no completion conditions of its own yet, so an empty answer there is not "silence".
          const needHasNoRequirements = inputs.existingRequirements !== undefined && inputs.existingRequirements.length === 0 && !/^(WAITING_|BLOCKED$)/.test(inputs.need.status);
          const groundingCorpus = groundingCorpusOf(inputs);
          const contract = checkRealityContract(modelProposal, { needHasNoRequirements, groundingCorpus });
          const enforceContract = (deps.realityContract ?? "ENFORCE") === "ENFORCE";
          if (enforceContract && hasViolations(contract) && attempt < maxRetries) {
            lastError = `REALITY_CONTRACT: ${correctionFor(contract)}`;
            await trace({ attempt, correction: { attempt: attempt + 1, reasons: semanticCorrectionReasons(contract), category: "SEMANTIC", retrying: true }, outcome: "INVALID_OUTPUT", failureKind: "INVALID_OUTPUT", validationError: lastError, model: meta?.model, requestId: meta?.requestId, providerProvenance: meta?.provenance, finishReason: response.finishReason, usage: response.usage, costEstimate: response.costEstimate, latencyMs: response.latencyMs, promptLength: prompt.length, providerInvocationId });
            compiled = compileReasoningContext(inputs, REQUESTED_OUTPUT_DESCRIPTION);
            continue;
          }
          const enforced = enforceContract ? enforceRealityContract(modelProposal, { needHasNoRequirements, groundingCorpus }) : { understanding: modelProposal, findings: [] as RealityContractFinding[] };
          let understanding = enforced.understanding;
          // SOV-0B: deterministic validation BETWEEN the model and the reducer. Unsupported claims are dropped/redacted and recorded, never silently trusted.
          let validation: ProposalValidation | undefined;
          if (deps.safety) {
            // SOV-0C: the same manifest decides the ALLOWED and the FORBIDDEN support sets (no second context store).
            const support = supportSetsFromContext(originalInputs, inputs, manifest!);
            const excludedTexts = support.forbiddenSources.map((f) => f.text);
            const supplied = [...(inputs.evidence ?? [])].filter((e) => isUntrusted(e.trustClass)).map((e) => e.proposition)
              .concat([...(inputs.activatedProjectRefs ?? []), ...(inputs.activatedPersonRefs ?? []), ...(inputs.activatedFieldRefs ?? [])].filter((r) => isUntrusted(r.trustClass)).map((r) => `${r.title ?? ""} ${r.description ?? ""}`));
            validation = validateProposal(understanding, { userDeclaredTexts: [inputs.originalSignalText ?? "", ...(inputs.explicitUserInstructions ?? [])].filter(Boolean), untrustedTexts: supplied, excludedTexts, forbiddenSources: support.forbiddenSources, allowedTexts: support.allowedTexts, siblingProjects: guardedSiblings(deps.safety), verifiedAuthorityRefs: deps.safety.verifiedAuthorityRefs });
            understanding = validation.proposal;
          }
          await trace({ contextManifest: manifest, validation: validation ? { findings: validation.findings, metrics: validation.metrics } : undefined, ...(enforced.findings.length ? { realityContractFindings: enforced.findings } : {}), ...(!enforceContract && hasViolations(contract) ? { realityContractObservations: contract } : {}), attempt, correctionsUsed: attempt, outcome: "VALID", model: meta?.model, requestId: meta?.requestId, providerProvenance: meta?.provenance, finishReason: response.finishReason, usage: response.usage, costEstimate: response.costEstimate, latencyMs: response.latencyMs, promptLength: prompt.length, providerInvocationId, proposal: modelProposal });
          return { summary: understanding.summary, confidence: undefined, payload: { artifact: understanding, providerName: provider.name, ...(validation ? { validation: { findings: validation.findings, metrics: validation.metrics }, contextManifest: manifest } : {}) } };
        }

        const providerInvocationId = await recordInvocation(prompt.length, startedAt, { succeeded: false, failureClass: "PROVIDER_ERROR", metadata: meta, retryCount: attempt });
        await trace({ attempt, correction: { attempt: attempt + 1, reasons: [schemaCorrectionReason(response.validation.error)], category: "SCHEMA", retrying: attempt < maxRetries }, outcome: "INVALID_OUTPUT", failureKind: "INVALID_OUTPUT", validationError: response.validation.error, model: meta?.model, requestId: meta?.requestId, providerProvenance: meta?.provenance, finishReason: response.finishReason, usage: response.usage, costEstimate: response.costEstimate, latencyMs: response.latencyMs, promptLength: prompt.length, providerInvocationId });
        lastError = response.validation.error;
        // Recompile is a no-op here (inputs haven't changed mid-retry) — kept as a call, not an early-bound variable, so a future version that re-fetches inputs on retry needs no structural change.
        compiled = compileReasoningContext(inputs, REQUESTED_OUTPUT_DESCRIPTION);
      }

      return honestUnknown(`provider never returned valid structured output after ${maxRetries + 1} attempt(s): ${lastError}`, { kind: "INVALID_OUTPUT" });
    },
  };
}
