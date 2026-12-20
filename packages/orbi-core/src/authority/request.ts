import type {
  ApprovalRequestRepository,
  ApprovalRequestRow,
  DecisionQueueEntryRow,
  DecisionQueueRepository,
  WaitConditionRepository,
  WaitConditionRow,
} from "@orbintu/db";
import type { ActionRiskLevel, AuthorityScope, WorkOwner } from "@orbintu/domain";

export interface RequestApprovalDeps {
  waitConditions: Pick<WaitConditionRepository, "create">;
  decisionQueue: Pick<DecisionQueueRepository, "create">;
  approvalRequests: Pick<ApprovalRequestRepository, "create">;
}

export interface RequestApprovalInput {
  needId: string;
  requirementId?: string;
  taskCapsuleId?: string;
  requestedBy: WorkOwner;
  proposedScope: AuthorityScope;
  /** Why is this needed. */
  reason: string;
  /** What exactly will happen. */
  whatWillHappen: string;
  riskLevel?: ActionRiskLevel;
  stateObjectId: string;
  stateObjectType: string;
  stateVersionSnapshot: number;
}

export interface RequestApprovalResult {
  waitCondition: WaitConditionRow;
  decisionQueueEntry: DecisionQueueEntryRow;
  approvalRequest: ApprovalRequestRow;
}

/**
 * The real, durable "O/Policy -> REQUIRE_APPROVAL/ASK_USER -> Decision
 * Queue -> ApprovalRequest" half of the human response loop — the
 * missing piece PR30 built the *resolution* side of
 * (`resolveDecisionResponse`) but not the *creation* side of. Creates,
 * in order:
 *
 * 1. A real `DecisionQueueEntry` — urgency `HIGH`, never batchable (a
 *    blocked write action is never queued for later the way an FYI can
 *    be), `requiresDecision: true`.
 * 2. A real `ApprovalRequest` carrying full Purpose Lineage (Need/
 *    Requirement/TaskCapsule/actionClass/resourceScope) and answering
 *    "why is this needed" (`reason`) / "what exactly will happen"
 *    (`whatWillHappen`) — never a vague "Allow ORBINTU?".
 * 3. A real `WaitCondition` (`kind: "AUTHORITY"`) whose `dependencyRef`
 *    names the `ApprovalRequest.id` — so the Need genuinely sleeps
 *    rather than being repeatedly re-evaluated while waiting on a human
 *    ("persistent intelligence != persistent compute," the same
 *    discipline PR26 established for `TIME`/`DEPENDENCY` conditions).
 *    `runSchedulerLoop` (already, unmodified, since PR26) treats any
 *    unresolved `WaitCondition` on the Need as an external dependency
 *    and terminates `WAIT` without re-running R/B/I — so creating this
 *    row is the entire mechanism that makes the Need stop being
 *    re-evaluated until a real human answer resolves it.
 *
 * `resolveDecisionResponse` (`resolve.ts`) is the real counterpart that
 * resolves this same `WaitCondition` once a `DecisionResponse` exists —
 * the concrete "Need wakes" step, closing the loop this function opens.
 */
export async function requestApproval(deps: RequestApprovalDeps, input: RequestApprovalInput): Promise<RequestApprovalResult> {
  const decisionQueueEntry = await deps.decisionQueue.create({
    needId: input.needId,
    requirementId: input.requirementId,
    summary: input.reason,
    urgency: "HIGH",
    requiresDecision: true,
    canBeBatched: false,
    status: "PENDING",
  });

  const approvalRequest = await deps.approvalRequests.create({
    decisionQueueEntryId: decisionQueueEntry.id,
    requestedBy: input.requestedBy,
    needId: input.needId,
    requirementId: input.requirementId,
    taskCapsuleId: input.taskCapsuleId,
    actionClass: input.proposedScope.actionClass,
    scope: input.proposedScope,
    reason: input.reason,
    whatWillHappen: input.whatWillHappen,
    riskLevel: input.riskLevel,
    stateObjectId: input.stateObjectId,
    stateObjectType: input.stateObjectType,
    stateVersionSnapshot: input.stateVersionSnapshot,
  });

  const waitCondition = await deps.waitConditions.create({
    needId: input.needId,
    kind: "AUTHORITY",
    description: input.whatWillHappen,
    dependencyRef: approvalRequest.id,
  });

  return { waitCondition, decisionQueueEntry, approvalRequest };
}
