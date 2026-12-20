import type { PolicyEffect, PolicyRule, PolicySourceLevel } from "@orbintu/domain";

export interface PolicyEvaluationRequest {
  /** The real, canonical action name being evaluated — matched exactly against PolicyRule.appliesTo (see policy-rule.ts). */
  appliesTo: string;
}

/** One rule actually considered during evaluation, in precedence order — the audit trail, not just the winner. */
export interface PolicyReason {
  sourceLevel: PolicySourceLevel;
  ruleId: string;
  effect: PolicyEffect;
  summary: string;
}

/** Two considered rules that disagreed — kept even though precedence already resolved the conflict, so a human/log can see it happened. */
export interface PolicyConflict {
  higherPrecedence: PolicyReason;
  lowerPrecedence: PolicyReason;
  resolution: string;
}

export interface AuthorityRequirement {
  /** Whether any real rule governs this action at all. If false, no policy has an opinion — this evaluator is silent, not permissive by assertion; a caller's own downstream gates still apply. */
  hasGoverningRule: boolean;
}

export interface ApprovalRequirement {
  required: boolean;
  reason?: string;
}

export interface PolicyDecision {
  effect: PolicyEffect;
  matchedRule?: PolicyRule;
  authorityRequirement: AuthorityRequirement;
  approvalRequirement: ApprovalRequirement;
  reasons: readonly PolicyReason[];
  conflicts: readonly PolicyConflict[];
}
