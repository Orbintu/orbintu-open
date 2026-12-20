import type { ScopeCandidate, ScopeResolutionOutcome, ScoredScopeCandidate } from "./types.js";

/**
 * POR-04 — Scope + Entity Resolution. Real, deterministic, mechanical
 * token-overlap scoring — same blunt discipline as B's own
 * `registry-provider.ts` and `learning/work-pattern.ts`'s cross-domain
 * check: minimum token length 4, no real NLP, no embeddings. A
 * candidate's score is the real fraction of *its own* title+description
 * tokens that the Signal text actually mentions — rewarding a Signal
 * that specifically names a candidate over one that only shares a
 * common word.
 */
function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length > 3);
}

function scoreCandidate(signalTokens: ReadonlySet<string>, candidate: ScopeCandidate): number {
  const candidateTokens = tokenize(`${candidate.title} ${candidate.description ?? ""}`);
  if (candidateTokens.length === 0) return 0;
  const overlap = candidateTokens.filter((token) => signalTokens.has(token)).length;
  return overlap / candidateTokens.length;
}

/**
 * REAL-5A: sharing ONE word with a multi-word candidate is not evidence
 * that the Signal is about it.
 *
 * N1FIX-D: nor, it turns out, is sharing exactly two — a flat `overlap
 * >= 2` bypass let a SHORT candidate TITLE (few distinctive tokens)
 * clear this bar from two ordinary, low-specificity words a long,
 * topically unrelated Signal happened to also contain (a real dogfood
 * failure: "Give me today what i do for my work." — 4 title tokens —
 * matched a tester-readiness investigation Signal on nothing but
 * "give" and "work"). The bar now scales with the candidate's own
 * TITLE vocabulary specifically (never the description): require
 * overlap to cover the *whole* title once it is small enough that
 * "whole" is a meaningful bar (as `size === 1` already did), and never
 * accept fewer than 3 overlapping title tokens once the title has more
 * to offer (`Math.min(size, 3)` reduces to `size` itself, i.e. a full
 * title match, whenever size <= 3).
 *
 * Deliberately title-only, not title+description: a candidate's own
 * description can legitimately add several unique words (a Project's
 * write-up, extra detail no short follow-up Signal would ever repeat)
 * that have no bearing on whether the Signal is actually referring to
 * the THING by name — diluting the overlap bar with those words would
 * wrongly punish a Signal that names a candidate exactly by its title
 * (e.g. "update my thesis project timeline" for a Project titled
 * "Thesis project"). `scoreCandidate` above still scores over
 * title+description together — description matches are real,
 * corroborating evidence for the score; they just aren't a
 * requirement for a TITLE-based match to already count as substantial.
 */
function titleOverlap(signalTokens: ReadonlySet<string>, candidate: ScopeCandidate): { overlap: number; size: number } {
  const t = new Set(tokenize(candidate.title));
  return { overlap: [...t].filter((x) => signalTokens.has(x)).length, size: t.size };
}
const hasSubstantialOverlap = (signalTokens: ReadonlySet<string>, c: ScopeCandidate) => { const { overlap, size } = titleOverlap(signalTokens, c); return size > 0 && overlap >= Math.min(size, 3); };

export interface ResolveScopeOptions {
  /** A candidate must clear this real score to ever become a SINGLE_MATCH. Default 0.5. */
  minConfidenceForSingleMatch?: number;
  /** The real gap the top-scoring candidate must have over the second-best to be trusted alone rather than treated as ambiguous. Default 0.15. */
  minMargin?: number;
}

const DEFAULT_MIN_CONFIDENCE = 0.5;
const DEFAULT_MIN_MARGIN = 0.15;

/**
 * Resolves whether a Signal belongs to an existing scope, multiple
 * plausible ones, a genuinely new one, or is too weak a match to call
 * either way. Never silently merges: a `SINGLE_MATCH` is only ever
 * returned when one real candidate both clears the confidence bar and
 * clearly beats every other real candidate by a real margin — a close
 * second-best candidate always downgrades the result to
 * `MULTIPLE_CANDIDATES`, preserving the ambiguity rather than guessing.
 */
export function resolveScope(signalText: string, candidates: readonly ScopeCandidate[], options: ResolveScopeOptions = {}): ScopeResolutionOutcome {
  const minConfidence = options.minConfidenceForSingleMatch ?? DEFAULT_MIN_CONFIDENCE;
  const minMargin = options.minMargin ?? DEFAULT_MIN_MARGIN;
  const signalTokens = new Set(tokenize(signalText));

  const scored: ScoredScopeCandidate[] = candidates
    .map((candidate) => ({ candidate, score: scoreCandidate(signalTokens, candidate) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return { kind: "NEW_SCOPE" };

  if (scored.length === 1) {
    const [only] = scored;
    if (only!.score >= minConfidence && hasSubstantialOverlap(signalTokens, only!.candidate)) {
      return { kind: "SINGLE_MATCH", candidate: only!.candidate, score: only!.score };
    }
    // N1FIX-D: a candidate that cleared the confidence FRACTION but never
    // substantially named itself (title-wise) is exactly the coincidental
    // case this milestone fixed — no real evidence, so NEW_SCOPE, not a
    // human question about a Need the Signal was never really about. A
    // candidate that never even cleared confidence is real-but-weak
    // evidence worth flagging (UNKNOWN, unchanged).
    if (only!.score >= minConfidence) return { kind: "NEW_SCOPE" };
    return { kind: "UNKNOWN", candidate: only!.candidate, score: only!.score };
  }

  const [top, second] = scored;
  const margin = top!.score - second!.score;
  if (top!.score >= minConfidence && margin >= minMargin && hasSubstantialOverlap(signalTokens, top!.candidate)) {
    return { kind: "SINGLE_MATCH", candidate: top!.candidate, score: top!.score };
  }

  // N1FIX-D: a real close-margin/no-single-winner case is genuinely
  // "multiple candidates" when at least two of them independently clear
  // the confidence bar — real ambiguity between two plausible matches
  // (unchanged from before). But when only ONE candidate clears it, the
  // margin failure means a second, weaker candidate merely kept it from
  // being a clean single winner — and whether that lone candidate is
  // real evidence or coincidence is exactly what `hasSubstantialOverlap`
  // (now title-scaled) already decides elsewhere in this function: a
  // real title match against a weak second is `UNKNOWN` (worth a human
  // question), but a candidate that only ever cleared the confidence
  // fraction via a couple of ordinary shared words — never really
  // naming the candidate — has no real evidence at all, and per the
  // invariant ("insufficient continuity confidence means create new,
  // not guess") becomes `NEW_SCOPE`, not a disambiguation question
  // about a Need the Signal was never actually about.
  const qualifying = scored.filter((s) => s.score >= minConfidence);
  if (qualifying.length >= 2) return { kind: "MULTIPLE_CANDIDATES", candidates: qualifying };
  if (qualifying.length === 1) {
    const [only] = qualifying;
    return hasSubstantialOverlap(signalTokens, only!.candidate)
      ? { kind: "UNKNOWN", candidate: only!.candidate, score: only!.score }
      : { kind: "NEW_SCOPE" };
  }
  return { kind: "NEW_SCOPE" };
}

/**
 * Reuses `resolveScope` to check whether a proposed new scope (its
 * own title/description, treated as the "signal") would genuinely
 * duplicate an existing one of the same real kind — a real,
 * deterministic dedup/merge-candidate check, never an automatic
 * merge. A `SINGLE_MATCH` result here means "flag this for human
 * review before creating a duplicate," never "merge automatically."
 */
export function findMergeCandidate(proposedTitle: string, proposedDescription: string | undefined, existingCandidates: readonly ScopeCandidate[], options?: ResolveScopeOptions): ScopeResolutionOutcome {
  const signalText = proposedDescription ? `${proposedTitle} ${proposedDescription}` : proposedTitle;
  return resolveScope(signalText, existingCandidates, options);
}
