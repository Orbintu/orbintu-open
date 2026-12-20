export type RepositoryEditAction =
  | { kind: "READ_FILE"; path: string }
  | { kind: "WRITE_FILE"; path: string; content: string }
  | { kind: "CREATE_FILE"; path: string; content: string }
  | { kind: "RUN_COMMAND"; command: string; args?: string[] };

export interface RepositoryEditPlan {
  taskCapsuleId: string;
  /** Every WRITE_FILE/CREATE_FILE/RUN_COMMAND action in this plan is checked against this one, real, already-issued ExecutionGrant — there is no other way for this runner to authorize a write. READ_FILE never consumes it. */
  executionGrantId: string;
  actions: RepositoryEditAction[];
}
