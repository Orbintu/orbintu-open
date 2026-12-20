import type { ActionSafetyAssessment, ActionSafetyContext } from "./types.js";
import { isAtLeastAsRisky } from "./classify.js";

/**
 * "O/Policy must account for: risk, authority, recovery availability,
 * verification quality" — this is that accounting, deterministic and
 * conservative by construction. This function grants nothing on its
 * own: `ALLOW` here means "this module raises no objection," never
 * "this action is now authorized" — a real `PolicyDecision`
 * (`@orbintu/policies`) still governs separately, same boundary-first
 * shape as `work-contract`'s `decisionRequiresHumanApproval` (this
 * module does not call `evaluatePolicy` itself, to avoid the same
 * circular dependency `@orbintu/policies` already has on
 * `@orbintu/orbi-core`).
 *
 * Priority order:
 * 1. No real authority actually granted -> DENY, regardless of how safe
 *    the action otherwise looks — "connected resource does not imply
 *    unrestricted authority" is not negotiable by a good risk profile.
 * 2. IRREVERSIBLE actions always require approval, even with a recovery
 *    plan and strong verification — there is nothing a recovery plan
 *    can promise for an effect that already left ORBINTU's boundary.
 * 3. DIFFICULT_TO_REVERSE actions require approval unless verification
 *    is STRONG *and* a real recovery plan exists — both, not either.
 * 4. REVERSIBLE_WRITE actions require approval only if verification is
 *    NONE (nothing has actually checked this is safe/ready yet) or no
 *    recovery plan exists — otherwise they're allowed outright.
 * 5. READ_ONLY actions are always allowed.
 */
export function assessActionSafety(context: ActionSafetyContext): ActionSafetyAssessment {
  const reasons: string[] = [];

  if (context.requiresAuthority && !context.authorityGranted) {
    return { decision: "DENY", reasons: ["this action requires authority the platform has not been granted"] };
  }

  if (context.riskLevel === "READ_ONLY") {
    return { decision: "ALLOW", reasons: ["read-only: nothing to reverse"] };
  }

  if (context.riskLevel === "IRREVERSIBLE") {
    return {
      decision: "REQUIRE_APPROVAL",
      reasons: ["IRREVERSIBLE actions always require human approval, regardless of recovery plan or verification quality"],
    };
  }

  if (isAtLeastAsRisky(context.riskLevel, "DIFFICULT_TO_REVERSE")) {
    if (context.verificationQuality === "STRONG" && context.hasRecoveryPlan) {
      return { decision: "ALLOW", reasons: ["DIFFICULT_TO_REVERSE, but strong verification and a real recovery plan both exist"] };
    }
    reasons.push("DIFFICULT_TO_REVERSE requires both strong verification and a real recovery plan");
    return { decision: "REQUIRE_APPROVAL", reasons };
  }

  // REVERSIBLE_WRITE
  if (context.verificationQuality === "NONE") {
    return { decision: "REQUIRE_APPROVAL", reasons: ["REVERSIBLE_WRITE but nothing has verified this is safe/ready yet"] };
  }
  if (!context.hasRecoveryPlan) {
    return { decision: "REQUIRE_APPROVAL", reasons: ["REVERSIBLE_WRITE but no real recovery plan exists"] };
  }
  return { decision: "ALLOW", reasons: ["REVERSIBLE_WRITE with a real recovery plan and at least weak verification"] };
}
