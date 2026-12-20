export class JobNotFoundError extends Error {
  constructor(public readonly jobId: string) {
    super(`No job with id "${jobId}"`);
    this.name = "JobNotFoundError";
  }
}

export class IllegalJobTransitionError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly fromState: string,
    public readonly attempted: string,
  ) {
    super(`Job "${jobId}" is ${fromState}; cannot ${attempted}`);
    this.name = "IllegalJobTransitionError";
  }
}

export class LeaseMismatchError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly heldBy: string | undefined,
    public readonly attemptedBy: string,
  ) {
    super(`Job "${jobId}" is leased by ${heldBy ?? "no one"}, not "${attemptedBy}"`);
    this.name = "LeaseMismatchError";
  }
}

export class RequestIdentityMismatchError extends Error {
  constructor(
    public readonly jobId: string,
    public readonly field: "request_id" | "trace_id",
    public readonly expected: string,
    public readonly actual: string,
  ) {
    super(`Job "${jobId}" ${field} mismatch: expected "${expected}", got "${actual}"`);
    this.name = "RequestIdentityMismatchError";
  }
}
