import type { EventRepository, EvidenceRepository, RequirementRepository } from "@orbintu/db";
import { listObservationInvocations, verifyEvidenceOrigin, type EvidenceOrigin, type ObservationInvocationRecord } from "./observation-ledger.js";
import { assessTruth, type InformationDemand, type TruthState } from "./truth.js";

/**
 * REAL-2 — what a grounded run can show, rebuilt entirely from persisted
 * state (Requirements, Evidence, observation invocations). It exposes
 * propositions, timestamps, digests and origins — never file contents or any
 * credential.
 */
export interface GroundedRequirementReport {
  requirementId: string;
  description: string;
  status: string;
  criticality: string;
  selected: { registrationId: string | null; source: string; scope: string | null; resourceId: string | null } | null;
  observations: Array<Pick<ObservationInvocationRecord, "invocationId" | "startedAt" | "endedAt" | "success" | "failureKind" | "exitCode" | "evidenceId">>;
  evidence: Array<{ id: string; type: string; proposition: string; observedAt: string; origin: EvidenceOrigin }>;
  truthState: TruthState;
  consequence: string;
}

export interface GroundingDeps {
  requirements: Pick<RequirementRepository, "listByNeed">;
  evidence: Pick<EvidenceRepository, "listBySubject" | "getById">;
  events: Pick<EventRepository, "listByWorkspace">;
}

export async function buildGroundedObservationReport(deps: GroundingDeps, workspaceId: string, needId: string, now: Date = new Date()): Promise<GroundedRequirementReport[]> {
  const invocations = await listObservationInvocations(deps.events, workspaceId);
  const out: GroundedRequirementReport[] = [];
  for (const requirement of await deps.requirements.listByNeed(needId)) {
    const mine = invocations.filter((i) => i.requirementId === requirement.id).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const rows = await deps.evidence.listBySubject("REQUIREMENT", requirement.id);
    if (mine.length === 0 && rows.length === 0) continue;
    const verdicts = await verifyEvidenceOrigin({ events: deps.events, evidence: deps.evidence }, workspaceId, rows.map((r) => r.id));
    const last = mine.at(-1);
    const demand: InformationDemand = { requirementId: requirement.id, question: requirement.description, kind: last?.demandKind ?? "UNSUPPORTED", requiresCurrentState: true };
    const assessment = assessTruth(demand, rows, now);
    out.push({
      requirementId: requirement.id, description: requirement.description, status: requirement.status, criticality: requirement.criticality,
      selected: last ? { registrationId: last.registrationId, source: last.source, scope: last.scope, resourceId: last.resourceId } : null,
      observations: mine.map((i) => ({ invocationId: i.invocationId, startedAt: i.startedAt, endedAt: i.endedAt, success: i.success, failureKind: i.failureKind, exitCode: i.exitCode, evidenceId: i.evidenceId })),
      evidence: rows.map((r) => ({ id: r.id, type: r.type, proposition: r.proposition, observedAt: r.observedAt.toISOString(), origin: verdicts.find((v) => v.evidenceId === r.id)?.origin ?? "OTHER" })),
      truthState: assessment.state,
      consequence: `Requirement is ${requirement.status}; truth state ${assessment.state} (${assessment.reason})`,
    });
  }
  return out;
}

export function renderGroundedObservationReport(items: readonly GroundedRequirementReport[]): string {
  if (items.length === 0) return "";
  const lines = ["## Grounded observation (REAL-2: resource/truth mechanism only — says nothing about semantic quality)", ""];
  for (const g of items) {
    lines.push(`### ${g.description}`, `- Requirement: ${g.status} (${g.criticality})`);
    lines.push(g.selected ? `- B selected: source ${g.selected.source}${g.selected.scope ? `:${g.selected.scope}` : ""}, resource ${g.selected.resourceId ?? "(none materialized)"}, registration ${g.selected.registrationId ?? "(explicit demand)"}` : "- B selected: (no observation invoked)");
    for (const o of g.observations) lines.push(`- Observation ${o.invocationId.slice(0, 8)}: ${o.success ? "succeeded" : `FAILED (${o.failureKind ?? "unknown"})`}${o.exitCode !== undefined ? `, exit ${o.exitCode}` : ""}, ${o.startedAt} -> ${o.endedAt}`);
    for (const e of g.evidence) lines.push(`- Evidence ${e.id.slice(0, 8)} [${e.type}] origin ${e.origin}, observed ${e.observedAt}: ${e.proposition}`);
    lines.push(`- Consequence: ${g.consequence}`, "");
  }
  return lines.join("\n");
}
