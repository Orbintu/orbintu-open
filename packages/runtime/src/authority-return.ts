import type { ApprovalRequestRepository, DecisionQueueEntryRow, DecisionQueueRepository, TaskCapsuleRepository, WaitConditionRepository } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import type { ActionClass, ActionRiskLevel, AuthorityScope, WorkOwner } from "@orbintu/domain";
import { requestApproval, type RequestApprovalResult } from "@orbintu/orbi-core";

/**
 * PC-10 — the real structural handler for `AUTHORITY_REQUIRED`/
 * `USER_DECISION_REQUIRED` NTU return events. `docs/CORE_PRODUCT_BASELINE.md`
 * (via RR-15) found the real gap precisely: these two `NTUEventType`
 * values already exist in `@orbintu/domain`, and the *whole rest of the
 * loop* — `requestApproval`/`resolveDecisionResponse`/
 * `authorizeAndConsumeExecutionGrant` (`@orbintu/orbi-core`'s `authority/`
 * module, real since PR30/PR35) — already exists and is already tested.
 * The only thing missing was the connection from an NTU return event to
 * that real mechanism. This module is exactly that connection, and
 * nothing else — no new primitive, no new state machine, no new
 * repository.
 *
 * Provider-independent, as the phase requires: nothing here calls a
 * model. No real NTU capability today (the only one is strictly
 * bounded read-only, see `packages/ntu-core`'s own inspection module)
 * ever actually emits `AUTHORITY_REQUIRED`/`USER_DECISION_REQUIRED` —
 * proven deterministically in this module's own tests via a fixture
 * input, never a fabricated live capability. A future write/command
 * capability is the first real caller.
 */
export interface AuthorityReturnDeps {
  taskCapsules: Pick<TaskCapsuleRepository, "getById">;
  waitConditions: Pick<WaitConditionRepository, "create">;
  decisionQueue: Pick<DecisionQueueRepository, "create">;
  approvalRequests: Pick<ApprovalRequestRepository, "create">;
}

export interface AuthorityRequiredReturnInput {
  taskCapsuleId: string;
  requestedBy: WorkOwner;
  actionClass: ActionClass;
  resourceScope: readonly string[];
  allowedOperations: readonly string[];
  prohibitedOperations?: readonly string[];
  /** Why this real action needs authority — never a vague "Allow ORBINTU?". */
  reason: string;
  /** What exactly will happen if approved. */
  whatWillHappen: string;
  riskLevel?: ActionRiskLevel;
}

/**
 * NTU signaled `AUTHORITY_REQUIRED` for a real TaskCapsule: routes into
 * the exact real "REQUIRE_APPROVAL -> Decision Queue -> ApprovalRequest
 * -> AUTHORITY WaitCondition" mechanism `requestApproval` already
 * builds — the Need genuinely sleeps (via the real WaitCondition) until
 * a real human answers, exactly as `resolveDecisionResponse`'s own doc
 * comment describes.
 */
export async function handleAuthorityRequiredReturn(deps: AuthorityReturnDeps, input: AuthorityRequiredReturnInput): Promise<RequestApprovalResult> {
  const capsule = await deps.taskCapsules.getById(input.taskCapsuleId);
  if (!capsule) throw new NotFoundError("TaskCapsule", input.taskCapsuleId);

  const proposedScope: AuthorityScope = {
    needRef: capsule.needId,
    requirementRef: capsule.requirementId,
    taskCapsuleRef: capsule.id,
    actionClass: input.actionClass,
    resourceScope: [...input.resourceScope],
    allowedOperations: [...input.allowedOperations],
    prohibitedOperations: [...(input.prohibitedOperations ?? [])],
  };

  return requestApproval(deps, {
    needId: capsule.needId,
    requirementId: capsule.requirementId,
    taskCapsuleId: capsule.id,
    requestedBy: input.requestedBy,
    proposedScope,
    reason: input.reason,
    whatWillHappen: input.whatWillHappen,
    riskLevel: input.riskLevel,
    stateObjectId: capsule.id,
    stateObjectType: "TASK_CAPSULE",
    stateVersionSnapshot: capsule.stateVersion,
  });
}

export interface UserDecisionRequiredReturnInput {
  taskCapsuleId: string;
  /** What NTU needs the human to decide — plain language, never a raw error. */
  question: string;
}

/**
 * NTU signaled `USER_DECISION_REQUIRED` — a genuinely different real
 * situation from `AUTHORITY_REQUIRED`: this is not a security/authority
 * escalation (no `ExecutionGrant` is the right outcome for "which
 * approach do you want"), so this reuses the exact same plain,
 * generic `DecisionQueueEntry` mechanism `formWork`'s own USER/SHARED
 * routing (RR-09) and `runSchedulerLoop`'s own `ASK_USER` termination
 * (PR27) already use — never a second decision-queue concept.
 */
export async function handleUserDecisionRequiredReturn(
  deps: Pick<AuthorityReturnDeps, "taskCapsules" | "decisionQueue">,
  input: UserDecisionRequiredReturnInput,
): Promise<DecisionQueueEntryRow> {
  const capsule = await deps.taskCapsules.getById(input.taskCapsuleId);
  if (!capsule) throw new NotFoundError("TaskCapsule", input.taskCapsuleId);

  return deps.decisionQueue.create({
    needId: capsule.needId,
    requirementId: capsule.requirementId,
    summary: input.question,
    urgency: "HIGH",
    requiresDecision: true,
    canBeBatched: false,
    status: "PENDING",
  });
}
