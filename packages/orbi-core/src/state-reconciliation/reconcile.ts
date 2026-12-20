import type { SignalCategory, SignalResolutionProposal } from "../signal-resolution/index.js";
import type { ScopeKind, ScopeResolutionOutcome } from "../scope-resolution/index.js";
import type { ReconciliationOutcome } from "./types.js";

/**
 * POR-05 — Personal State Reconciler. `current canonical state +
 * validated SignalResolution proposal + evidence/policy = legal state
 * mutations` made concrete for the four real entity kinds this
 * platform already persists that a resolved Signal can legitimately
 * become (Need, Goal, Project, Responsibility — POR-02). Every other
 * real `SignalCategory` (TASK/DECISION/POLICY/RESOURCE/REFERENCE/
 * ROUTINE/WATCH/WAIT/INFORMATION_UPDATE/KNOWLEDGE/EXPLORATION)
 * honestly reports `DEFERRED` — this reconciler has no real
 * reconciliation rule for them yet, and reporting `DEFERRED` is the
 * honest alternative to silently forcing every unhandled category
 * through the Need/Goal/Project/Responsibility path.
 *
 * "Avoid duplicate objects" is structural, not a suggestion:
 * `SINGLE_MATCH` always becomes `REUSE`, never `CREATE`.
 * `MULTIPLE_CANDIDATES`/`UNKNOWN` always become
 * `REQUIRE_HUMAN_DISAMBIGUATION` — this function never picks a
 * candidate to "probably" reuse, and never creates a possibly-
 * duplicate object just because scope resolution was uncertain.
 */
// POR-03's own SIGNAL_CATEGORIES has no RESPONSIBILITY member — a
// Responsibility (POR-02) is real, ongoing, and typically declared
// deliberately by the person, not resolved from one messy Signal the
// way a Need/Goal/Project can be. If a real need to resolve a Signal
// directly into a new Responsibility ever surfaces, that is a real
// change to POR-03's own category vocabulary first, not something to
// smuggle in here.
const CATEGORY_TO_ENTITY_KIND: Partial<Record<SignalCategory, ScopeKind>> = {
  NEED: "NEED",
  GOAL: "GOAL",
  PROJECT: "PROJECT",
};

/**
 * A real, mechanical placeholder title — the raw Signal text,
 * truncated to a sane length — never a fabricated "good" title. This
 * reconciler has no live model call available to compose one; a
 * caller with a real, live-configured provider may replace this with
 * a genuinely composed title before actually creating the entity —
 * that composition is not this deterministic layer's job.
 */
const MAX_MECHANICAL_TITLE_LENGTH = 120;

function mechanicalTitleFrom(signalText: string): string {
  const trimmed = signalText.trim();
  return trimmed.length <= MAX_MECHANICAL_TITLE_LENGTH ? trimmed : `${trimmed.slice(0, MAX_MECHANICAL_TITLE_LENGTH - 1)}…`;
}

export interface ReconcilePersonalStateInput {
  signalText: string;
  signalProposal: SignalResolutionProposal;
  scopeOutcome: ScopeResolutionOutcome;
}

export function reconcilePersonalState(input: ReconcilePersonalStateInput): ReconciliationOutcome {
  const { signalProposal, scopeOutcome } = input;

  if (signalProposal.category === "NO_ACTION") {
    return { type: "NO_ACTION", reason: signalProposal.rationale, sourceSignalProposal: signalProposal };
  }

  const entityKind = CATEGORY_TO_ENTITY_KIND[signalProposal.category];
  if (!entityKind) {
    return {
      type: "DEFERRED",
      category: signalProposal.category,
      reason: `No real reconciliation rule exists yet for category ${signalProposal.category}`,
      sourceSignalProposal: signalProposal,
    };
  }

  switch (scopeOutcome.kind) {
    case "SINGLE_MATCH":
      return {
        type: "REUSE",
        entityKind,
        id: scopeOutcome.candidate.id,
        rationale: `Real scope match (score ${scopeOutcome.score.toFixed(2)}) — reusing rather than creating a duplicate`,
        sourceSignalProposal: signalProposal,
      };

    case "NEW_SCOPE":
      return {
        type: "CREATE",
        entityKind,
        title: mechanicalTitleFrom(input.signalText),
        rationale: "No existing scope matched — proposing a new one",
        sourceSignalProposal: signalProposal,
      };

    case "MULTIPLE_CANDIDATES":
      return {
        type: "REQUIRE_HUMAN_DISAMBIGUATION",
        entityKind,
        candidates: scopeOutcome.candidates,
        rationale: "Multiple real candidate scopes matched too closely to pick one — never silently merged",
        sourceSignalProposal: signalProposal,
      };

    case "UNKNOWN":
      return {
        type: "REQUIRE_HUMAN_DISAMBIGUATION",
        entityKind,
        candidates: [{ candidate: scopeOutcome.candidate, score: scopeOutcome.score }],
        rationale: "A single real candidate scored too low to trust alone — low confidence preserves ambiguity rather than guessing",
        sourceSignalProposal: signalProposal,
      };
  }
}
