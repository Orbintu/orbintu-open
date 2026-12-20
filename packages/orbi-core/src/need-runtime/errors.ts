/**
 * Thrown when a requested status transition is not in the legal
 * transition graph for that entity — before any database write is
 * attempted, so an illegal request never touches persisted state.
 */
export class IllegalTransitionError extends Error {
  constructor(
    public readonly entity: "Need" | "Requirement" | "Hypothesis",
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`Illegal ${entity} transition: ${from} -> ${to}`);
    this.name = "IllegalTransitionError";
  }
}

/**
 * Thrown when a transition to a status that requires supporting evidence
 * (currently: Requirement -> VERIFIED) is requested without it. This is
 * the code-level enforcement of "Model claim is not Evidence" /
 * "Inference is not authority": there is no path to VERIFIED that skips
 * naming the Evidence that justifies it.
 */
export class MissingEvidenceError extends Error {
  constructor(
    public readonly entity: "Requirement",
    public readonly to: string,
  ) {
    super(`${entity} transition to ${to} requires an evidenceId`);
    this.name = "MissingEvidenceError";
  }
}
