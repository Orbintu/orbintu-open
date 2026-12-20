import type { EvidenceProjection, NeedEvidenceSummary } from "@orbintu/experience-contracts";

/** Builds cross-Need `EvidenceProjection`s from a Need's own already-built `NeedEvidenceSummary` (`buildNeedProjection`'s `evidenceSummary` field) — no re-derivation, just attaching the owning Need's id. */
export function buildEvidenceProjections(needId: string, evidenceSummary: NeedEvidenceSummary): EvidenceProjection[] {
  return evidenceSummary.items.map((item) => ({ ...item, needId }));
}
