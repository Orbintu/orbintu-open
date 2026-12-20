import type { NeedStatus, RequirementStatus, DemandType } from "@orbintu/domain";
import type { AtomCoverage, FrontierAtomResult, RequirementSufficiencyStatus, SupplierCandidate } from "@orbintu/orbi-core";
import { allocateWorkOwner } from "./allocation.js";

/**
 * INTEL-7 — the Work Formation Gate. Pure and deterministic: given the
 * canonical readiness (INTEL-6 MSI + Human Working Frontier) it decides
 * which Work SHOULD exist. It consumes the frontier's CAN/WANTS/MUST
 * result as-is (no allocation logic is rebuilt here) and never creates
 * anything itself. Any failed requirement-level gate means NO Work at all.
 */
export interface VerificationFeasibility {
  feasible: boolean;
  method?: "SYSTEM_VALIDATION" | "HUMAN_REVIEW" | "COVERED_VERIFICATION_CAPABILITY";
  sourceRef?: string;
  description?: string;
}

export interface AtomFormationInput {
  demandType: DemandType;
  description: string;
  demandAtomId?: string;
  frontier: FrontierAtomResult;
  coverage: AtomCoverage;
  verification: VerificationFeasibility;
}

export interface WorkFormationGateInput {
  needStatus: NeedStatus;
  requirementStatus: RequirementStatus;
  /** Sufficiency of THIS Requirement from Need-level MSI. */
  requirementSufficiency: RequirementSufficiencyStatus | undefined;
  /** The recorded MSI/frontier entry matches the freshly computed canonical fingerprint (and, if a caller supplied a precomputed readiness, it equals the fresh one). */
  readinessCurrent: boolean;
  atoms: readonly AtomFormationInput[];
}

export type AtomWorkKind = "MACHINE_WORK" | "SHARED_WORK" | "HUMAN_WORK" | "APPROVAL_WORK" | "APPROVAL_GATED_MACHINE_WORK" | "NO_WORK_WAIT" | "NO_WORK_BLOCKED" | "NO_WORK_GATE_FAILED";

export interface AtomWorkDecision {
  atom: AtomFormationInput;
  kind: AtomWorkKind;
  reasonCodes: readonly string[];
  supplier?: SupplierCandidate;
}

export interface WorkFormationDecision {
  formable: boolean;
  gateFailures: readonly string[];
  atoms: readonly AtomWorkDecision[];
  /** Atoms for which the pre-INTEL-7 allocation (`allocateWorkOwner`) would have produced machine/shared Work but this gate correctly produced none / something else. */
  wrongWorkPrecursorsPrevented: readonly { description: string; naiveOwner: string; kind: AtomWorkKind; reason: string }[];
}

// INTEL-9: WAITING_USER (the person owes an answer elsewhere on this Need) does not stop justified Work for other conditions; WAITING_INFORMATION/BLOCKED (asleep) still do.
const ACTIVE_NEED: readonly NeedStatus[] = ["UNDERSTANDING", "READY_FOR_WORK", "EXECUTING", "WAITING_USER"];
const ACTIONABLE: readonly RequirementStatus[] = ["UNSATISFIED", "PARTIAL"];
const MACHINE_CLASSES = new Set(["MACHINE_CAPABILITY", "REGISTERED_COMMAND", "I_SOURCE", "SKILL"]);

function findSupplier(atom: AtomFormationInput): SupplierCandidate | undefined {
  const pool = [...atom.coverage.suppliers, ...atom.coverage.rejected].filter((s) => !s.requiresHuman && MACHINE_CLASSES.has(s.supplierClass) && s.role === "SUPPLIER");
  return pool.find((s) => s.ref === atom.frontier.machineSupplierRef) ?? pool[0];
}
function findContributor(atom: AtomFormationInput): SupplierCandidate | undefined {
  return atom.coverage.suppliers.find((s) => s.role === "CONTRIBUTOR" && s.supplierClass === "MACHINE_CAPABILITY");
}

export function decideWorkFormation(input: WorkFormationGateInput): WorkFormationDecision {
  const failures: string[] = [];
  if (!ACTIVE_NEED.includes(input.needStatus)) failures.push(`NEED_NOT_ACTIVE:${input.needStatus}`);
  if (!ACTIONABLE.includes(input.requirementStatus)) failures.push(`REQUIREMENT_NOT_ACTIONABLE:${input.requirementStatus}`);
  if (!input.readinessCurrent) failures.push("READINESS_NOT_CURRENT");
  if (input.requirementSufficiency !== "SUFFICIENT") failures.push(`REQUIREMENT_NOT_SUFFICIENT:${input.requirementSufficiency ?? "UNKNOWN"}`);

  const prevented: { description: string; naiveOwner: string; kind: AtomWorkKind; reason: string }[] = [];
  const decide = (atom: AtomFormationInput): AtomWorkDecision => {
    const d = (kind: AtomWorkKind, reasonCodes: string[], supplier?: SupplierCandidate): AtomWorkDecision => ({ atom, kind, reasonCodes, supplier });
    if (failures.length > 0) return d("NO_WORK_GATE_FAILED", failures);
    const a = atom.frontier.assignment;
    if (a === "WAIT") return d("NO_WORK_WAIT", ["FRONTIER_WAIT"]);
    if (a === "BLOCKED") return d("NO_WORK_BLOCKED", ["FRONTIER_BLOCKED", ...atom.frontier.reasonCodes]);
    if (a === "USER") return d("HUMAN_WORK", ["FRONTIER_USER"]);
    if (a === "APPROVAL_REQUIRED") {
      if (atom.demandType === "AUTHORITY") return d("APPROVAL_WORK", ["AUTHORITY_NON_DELEGABLE"]);
      const supplier = findSupplier(atom);
      if (!supplier) return d("NO_WORK_GATE_FAILED", ["NO_MACHINE_SUPPLIER_FOR_APPROVAL_GATED_WORK"]);
      if (!atom.verification.feasible) return d("NO_WORK_GATE_FAILED", ["VERIFICATION_NOT_FEASIBLE"]);
      return d("APPROVAL_GATED_MACHINE_WORK", ["MACHINE_EXECUTION_AFTER_EXPLICIT_APPROVAL"], supplier);
    }
    if (a === "SHARED") {
      const supplier = findSupplier(atom) ?? findContributor(atom);
      if (!supplier) return d("HUMAN_WORK", ["SHARED_WITH_NO_MACHINE_SUPPLIER_HUMAN_PORTION_ONLY"]);
      return d("SHARED_WORK", ["MACHINE_PORTION_ONLY_HUMAN_PORTION_EXPLICIT"], supplier);
    }
    // MACHINE
    const supplier = findSupplier(atom);
    if (!supplier || supplier.usability === "BLOCKED") return d("NO_WORK_GATE_FAILED", ["NO_USABLE_MACHINE_SUPPLIER"]);
    if (!atom.verification.feasible) return d("NO_WORK_GATE_FAILED", ["VERIFICATION_NOT_FEASIBLE"]);
    return d("MACHINE_WORK", ["FRONTIER_MACHINE_GATES_PASSED"], supplier);
  };

  const atoms = input.atoms.map(decide);
  for (const d of atoms) {
    const naive = allocateWorkOwner({ demandType: d.atom.demandType, coverageSourceKind: d.supplier?.supplierClass === "SKILL" ? "SKILL" : d.supplier ? "MACHINE" : undefined });
    const machineKinds: AtomWorkKind[] = ["MACHINE_WORK", "SHARED_WORK", "APPROVAL_GATED_MACHINE_WORK"];
    if ((naive === "NTU" || naive === "SHARED") && !machineKinds.includes(d.kind)) prevented.push({ description: d.atom.description, naiveOwner: naive, kind: d.kind, reason: d.reasonCodes.join(",") });
  }
  return { formable: failures.length === 0, gateFailures: failures, atoms, wrongWorkPrecursorsPrevented: prevented };
}
