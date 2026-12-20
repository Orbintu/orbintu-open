import type { EvidenceRow } from "@orbintu/db";
import type { RequirementStatus, VerificationMethod } from "@orbintu/domain";

export interface VerifyRequirementInput {
  requirementId: string;
  method: VerificationMethod;
  /** Real, already-persisted Evidence row ids — never a bare NTU-run/task claim; there is no code path here that accepts anything but a real Evidence id, which is the structural half of "never reuse the same unsupported NTU assertion as its own proof." */
  evidenceRefs: readonly string[];
}

export type VerificationOutcome = "VERIFIED" | "FAILED";

export interface VerificationFailure {
  reason: string;
}

export interface VerificationResult {
  outcome: VerificationOutcome;
  method: VerificationMethod;
  requirementId: string;
  requirementStatus: RequirementStatus;
  evidenceRefs: readonly string[];
  failure?: VerificationFailure;
}

/** Pure per-method structural check over already-fetched, real Evidence rows — no I/O, no repository access. */
export type MethodRequirementCheck = (rows: readonly EvidenceRow[]) => VerificationFailure | undefined;
