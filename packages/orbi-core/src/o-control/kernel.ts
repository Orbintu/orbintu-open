import type { OControlAction } from "./action.js";
import { assertLegalControlTransition, type OControlState } from "./state.js";
import { checkReadinessGate, evaluatePolicies, type ControlContext, type PolicyGate } from "./gates.js";
import type { OControlPorts, RBIProposal } from "./ports.js";
import { PolicyBlockedError, ReadinessBlockedError } from "./errors.js";

export interface SelectActionInput {
  currentState: OControlState;
  requestedAction: OControlAction;
  context: ControlContext;
  policies?: readonly PolicyGate[];
}

export interface OControlDecision {
  action: OControlAction;
  fromState: OControlState;
  nextState: OControlState;
  reason: string;
  /** Present only when `action` was RUN_R/RUN_B/RUN_I. */
  proposal?: RBIProposal;
}

const PORT_ACTIONS = new Set<OControlAction>(["RUN_R", "RUN_B", "RUN_I"]);

function portFor(ports: OControlPorts, action: OControlAction) {
  switch (action) {
    case "RUN_R":
      return ports.r;
    case "RUN_B":
      return ports.b;
    case "RUN_I":
      return ports.i;
    default:
      return undefined;
  }
}

/**
 * O's control kernel: validates a requested action against the legal
 * transition graph, then readiness gates, then caller-supplied policy
 * gates — in that order, each a hard stop before the next check runs —
 * and only then executes it. "Executing" RUN_R/RUN_B/RUN_I means
 * invoking the corresponding port and carrying its proposal forward;
 * the other five actions are validated leaf decisions with no side
 * effect here.
 *
 * This function selects among the 8 actions in the sense of validating
 * and finalizing the one it's asked to take — it does not itself decide
 * *which* action is best (that heuristic/judgment is real reasoning,
 * explicitly out of scope for this milestone). A future orchestration
 * loop (or O/R/B/I once real) decides what to request; this kernel is
 * the deterministic gatekeeper.
 */
export async function selectNextAction(
  ports: OControlPorts,
  input: SelectActionInput,
): Promise<OControlDecision> {
  const { currentState, requestedAction, context, policies } = input;

  assertLegalControlTransition(currentState, requestedAction);

  const readiness = checkReadinessGate(requestedAction, context);
  if (!readiness.allowed) {
    throw new ReadinessBlockedError(requestedAction, readiness.reason ?? "readiness gate failed");
  }

  const policyResult = evaluatePolicies(policies, requestedAction, context);
  if (!policyResult.allowed) {
    throw new PolicyBlockedError(requestedAction, policyResult.reason);
  }

  let proposal: RBIProposal | undefined;
  if (PORT_ACTIONS.has(requestedAction)) {
    const port = portFor(ports, requestedAction);
    proposal = await port!.run(currentState, context);
  }

  return {
    action: requestedAction,
    fromState: currentState,
    nextState: requestedAction,
    reason: `${requestedAction} legal from ${currentState}, readiness and policy gates passed`,
    proposal,
  };
}
