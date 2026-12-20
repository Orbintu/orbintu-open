import type { LearningItem, LearningProjection } from "@orbintu/experience-contracts";
import type { HowOrbiWorksView } from "@orbintu/runtime";
import type { LearningCandidateRow } from "@orbintu/db";

/**
 * Adapts `@orbintu/runtime`'s real `HowOrbiWorksView`
 * (`buildHowOrbiWorks` — already the real, plain-language
 * statement/scope/state/source for every learned pattern and standing
 * rule) into the versioned `LearningProjection` contract, enriched
 * with the real `confidence`/`sourceRef` from each item's matching raw
 * `LearningCandidateRow` (joined by id — a `RULE`-kind item has no
 * matching row and gets `confidence: null`/`evidenceRef: null`, never
 * a fabricated number). `controls` is derived only from the item's own
 * real `canCorrect`/`canForget` flags — never offers a control with no
 * real backing mutation (see `@orbintu/experience-contracts`'
 * `LearningControlSchema` doc comment for why "Make project-specific"/
 * "Make global" are never included).
 */
export function buildLearningProjection(view: HowOrbiWorksView, candidates: LearningCandidateRow[]): LearningProjection {
  const candidateById = new Map(candidates.map((c) => [c.id, c]));
  const items: LearningItem[] = view.items.map((item) => {
    const candidate = candidateById.get(item.id);
    const controls: LearningItem["controls"] = [];
    if (item.canCorrect) controls.push("CORRECT");
    if (item.canForget) controls.push("REJECT");
    return {
      id: item.id,
      kind: item.kind,
      area: item.area,
      statement: item.statement,
      scope: item.scope,
      sourceType: item.source,
      state: item.state,
      confidence: candidate ? candidate.confidence : null,
      evidenceRef: candidate ? candidate.sourceRef : null,
      effect: view.authorityNote,
      controls,
    };
  });
  return { items, authorityNote: view.authorityNote, isEmpty: items.length === 0 };
}
