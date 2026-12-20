import type { DemandAtomRow, RequirementRepository, WorkNodeRow, WorkRepository } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import { evaluateReadiness } from "@orbintu/orbi-core";
import { NotReadyForWorkError } from "./errors.js";
import type { CompileWorkInput } from "./types.js";

export interface CompileWorkResult {
  demandAtoms: DemandAtomRow[];
  workNodes: WorkNodeRow[];
}

export interface CompileWorkDeps {
  requirements: Pick<RequirementRepository, "getById">;
  work: Pick<WorkRepository, "createDemandAtom" | "createWorkNode">;
}

/**
 * Turns an explicit Work plan into persisted DemandAtom/WorkNode rows,
 * guarded by the same readiness check O's FORM_WORK action is gated on
 * (Minimum Sufficient Intelligence's canFormWork verdict) — "No
 * unsatisfied Requirement means no new Work" is enforced here by fetching
 * the Requirement's *current, real* status and refusing before writing
 * anything, not by trusting a caller-supplied status.
 *
 * Not atomic: DemandAtoms and WorkNodes are created with separate
 * repository calls, not inside one database transaction (packages/db's
 * repositories aren't transaction-composable across calls today). A
 * failure partway through can leave DemandAtoms without their intended
 * WorkNodes. Acceptable for V0 — revisit if this proves risky in
 * practice, e.g. by adding a transaction-aware repository variant.
 */
export async function compileWork(deps: CompileWorkDeps, input: CompileWorkInput): Promise<CompileWorkResult> {
  const requirement = await deps.requirements.getById(input.requirementId);
  if (!requirement) throw new NotFoundError("Requirement", input.requirementId);

  const assessment = evaluateReadiness({ requirementStatus: requirement.status });
  if (!assessment.canFormWork.ready) {
    throw new NotReadyForWorkError(input.requirementId, assessment.canFormWork.rationale);
  }

  const demandAtoms: DemandAtomRow[] = [];
  for (const spec of input.demandAtoms) {
    demandAtoms.push(
      await deps.work.createDemandAtom({
        requirementId: input.requirementId,
        type: spec.type,
        description: spec.description,
      }),
    );
  }

  const workNodes: WorkNodeRow[] = [];
  for (const spec of input.workNodes) {
    let demandAtomId: string | null = null;
    if (spec.demandAtomIndex !== undefined) {
      const demandAtom = demandAtoms[spec.demandAtomIndex];
      if (!demandAtom) {
        throw new RangeError(
          `WorkNodeSpec.demandAtomIndex ${spec.demandAtomIndex} is out of range (${demandAtoms.length} DemandAtom(s) compiled)`,
        );
      }
      demandAtomId = demandAtom.id;
    }
    workNodes.push(
      await deps.work.createWorkNode({
        requirementId: input.requirementId,
        demandAtomId,
        owner: spec.owner,
        title: spec.title,
        description: spec.description ?? null,
      }),
    );
  }

  return { demandAtoms, workNodes };
}
