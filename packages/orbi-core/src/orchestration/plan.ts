import type { RequirementCriticality } from "@orbintu/db";
import type { WorkOwner } from "@orbintu/domain";
import { RESOLVED_STATUSES, type NeedOrchestrationPlan, type RequirementOrchestrationEntry, type RequirementOrchestrationInput, type RequirementOwnership } from "./types.js";

const CRITICALITY_ORDER: Readonly<Record<RequirementCriticality, number>> = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

function deriveOwnership(owners: readonly WorkOwner[]): RequirementOwnership {
  if (owners.length === 0) return "UNASSIGNED";
  const hasUser = owners.some((o) => o === "USER" || o === "EXTERNAL_HUMAN");
  const hasMachine = owners.some((o) => o === "NTU" || o === "EXTERNAL_SYSTEM");
  if (hasUser && hasMachine) return "SHARED";
  if (hasUser) return "USER";
  if (hasMachine) return "MACHINE";
  return "SHARED"; // every WorkNode is itself already owner "SHARED"
}

/**
 * Deterministic, table-free — no ML, no heuristic scoring beyond a fixed
 * criticality ordering, mirroring every other real decision table in
 * this package (`gaps.ts`, `msi/evaluator.ts`). Answers the roadmap's
 * own questions over a Need's full Requirement graph: which Requirement
 * deserves work next (`readyToWorkNow`, critical-first), which may run
 * concurrently (every entry in `readyToWorkNow` — none of them names any
 * of the others as a dependency, by construction of `isBlocked`), which
 * must wait (`blocked`), and which require a human decision
 * (`needsHumanDecision`).
 *
 * Never picks *which* Requirement to actually dispatch to
 * `runSchedulerLoop` (that remains a caller's job — this module does not
 * depend on `scheduler/`, and `scheduler/` does not depend on this
 * module, avoiding a circular relationship neither package needs); never
 * executes or schedules NTU/TaskCapsule work; never lets a machine-owned
 * Requirement override a real human-owned one — `needsHumanDecision` is
 * computed independently of `readyToWorkNow`, so both can be true for the
 * same Requirement (it is ready for *someone* to work on, but that
 * someone is a human).
 */
export function planNeedOrchestration(needId: string, requirements: readonly RequirementOrchestrationInput[]): NeedOrchestrationPlan {
  const byId = new Map(requirements.map((r) => [r.id, r]));

  const entries: RequirementOrchestrationEntry[] = requirements.map((req) => {
    const isResolved = RESOLVED_STATUSES.has(req.status);
    const blockedBy = req.dependsOn.filter((depId) => {
      const dep = byId.get(depId);
      return dep !== undefined && !RESOLVED_STATUSES.has(dep.status);
    });
    const isBlocked = blockedBy.length > 0 || req.status === "BLOCKED";
    const readyForWork = (req.status === "UNSATISFIED" || req.status === "PARTIAL") && !isBlocked;
    const ownership = deriveOwnership(req.workNodeOwners);
    const needsHumanDecision = req.status === "UNKNOWN" || (readyForWork && (ownership === "USER" || ownership === "SHARED"));

    return {
      requirementId: req.id,
      status: req.status,
      criticality: req.criticality,
      ownership,
      blockedBy,
      isBlocked,
      isResolved,
      readyForWork,
      needsHumanDecision,
    };
  });

  const readyToWorkNow = entries
    .filter((e) => e.readyForWork)
    .sort((a, b) => CRITICALITY_ORDER[a.criticality] - CRITICALITY_ORDER[b.criticality])
    .map((e) => e.requirementId);

  return {
    needId,
    entries,
    readyToWorkNow,
    blocked: entries.filter((e) => e.isBlocked).map((e) => ({ requirementId: e.requirementId, blockedBy: e.blockedBy })),
    needsHumanDecision: entries.filter((e) => e.needsHumanDecision).map((e) => e.requirementId),
    machineOwned: entries.filter((e) => e.ownership === "MACHINE" || e.ownership === "SHARED").map((e) => e.requirementId),
    userOwned: entries.filter((e) => e.ownership === "USER" || e.ownership === "SHARED").map((e) => e.requirementId),
    criticalUnresolved: entries.filter((e) => !e.isResolved && (e.criticality === "CRITICAL" || e.criticality === "HIGH")).map((e) => e.requirementId),
    optionalUnresolved: entries.filter((e) => !e.isResolved && (e.criticality === "LOW" || e.criticality === "NORMAL")).map((e) => e.requirementId),
    allResolved: entries.every((e) => e.isResolved),
  };
}
