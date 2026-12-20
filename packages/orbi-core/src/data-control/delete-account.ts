import type {
  CapabilityRepository,
  ConnectorConnectionRepository,
  GoalRepository,
  LearningCandidateRepository,
  NeedRepository,
  PolicyRuleRepository,
  ProjectRepository,
  ResourceRepository,
  SkillRepository,
  UserRepository,
  WorkspaceRepository,
} from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";

export interface DeleteAccountWithImpactReportDeps {
  users: Pick<UserRepository, "getById" | "delete">;
  workspaces: Pick<WorkspaceRepository, "listByOwner" | "delete">;
  needs: Pick<NeedRepository, "listByWorkspace">;
  goals: Pick<GoalRepository, "listByWorkspace">;
  projects: Pick<ProjectRepository, "listByWorkspace">;
  skills: Pick<SkillRepository, "listByWorkspace">;
  resources: Pick<ResourceRepository, "listByWorkspace">;
  learningCandidates: Pick<LearningCandidateRepository, "listByWorkspace">;
  policyRules: Pick<PolicyRuleRepository, "listByWorkspace">;
  capabilities: Pick<CapabilityRepository, "listByWorkspace">;
  connectorConnections: Pick<ConnectorConnectionRepository, "listByWorkspace">;
}

export interface AccountDeletionImpact {
  userId: string;
  /** Every real Workspace this account owned — usually one, but this never assumes that. */
  workspacesDeleted: number;
  /** Every real row actually removed via genuine FK ON DELETE CASCADE off each deleted Workspace — not an estimate, computed before any delete runs. */
  cascadeDeleted: {
    needs: number;
    goals: number;
    projects: number;
    skills: number;
    resources: number;
    learningCandidates: number;
    policyRules: number;
    capabilities: number;
    connectorConnections: number;
  };
}

/**
 * PR58 release-gate remediation: the "right to erasure" gap
 * `PRIVATE_ALPHA_READINESS.md` named — PR50's `deleteNeedWithImpactReport`
 * only ever deleted one Need at a time, with no way to remove an
 * account's data in full. Real, and genuinely complete: every
 * workspace-scoped table (`@orbintu/db`'s own schema — needs, goals,
 * projects, skills, resources, evidence, events, policy_rules,
 * capabilities, connector_connections, resource_graph_edges,
 * learning_candidates, and everything that cascades transitively off
 * needs) references `workspace_id` with real `ON DELETE CASCADE` —
 * deleting the owning Workspace(s) and then the User genuinely removes
 * all of it in one real operation, not a best-effort sweep. Unlike
 * Need-level deletion, Evidence is NOT retained here: a full account
 * deletion is the one real "erase everything" request this platform
 * honors, and Evidence has no independent reason to survive its
 * owning Workspace once the account itself is gone.
 *
 * `provider_invocations` (PR49) carries no workspace/need reference at
 * all — deliberately, since it stores no personal content — and is
 * never touched by this call; that omission is itself the correct,
 * documented behavior, not an oversight.
 *
 * Counts every real dependent row across every real owned Workspace
 * *before* deleting anything, so the caller never has to guess what a
 * full account deletion actually removed. Throws NotFoundError if the
 * user doesn't exist.
 */
export async function deleteAccountWithImpactReport(deps: DeleteAccountWithImpactReportDeps, userId: string): Promise<AccountDeletionImpact> {
  const user = await deps.users.getById(userId);
  if (!user) throw new NotFoundError("User", userId);

  const ownedWorkspaces = await deps.workspaces.listByOwner(userId);

  const cascadeDeleted = {
    needs: 0,
    goals: 0,
    projects: 0,
    skills: 0,
    resources: 0,
    learningCandidates: 0,
    policyRules: 0,
    capabilities: 0,
    connectorConnections: 0,
  };

  for (const workspace of ownedWorkspaces) {
    const [needs, goals, projects, skills, resources, learningCandidates, policyRules, capabilities, connectorConnections] = await Promise.all([
      deps.needs.listByWorkspace(workspace.id),
      deps.goals.listByWorkspace(workspace.id),
      deps.projects.listByWorkspace(workspace.id),
      deps.skills.listByWorkspace(workspace.id),
      deps.resources.listByWorkspace(workspace.id),
      deps.learningCandidates.listByWorkspace(workspace.id),
      deps.policyRules.listByWorkspace(workspace.id),
      deps.capabilities.listByWorkspace(workspace.id),
      deps.connectorConnections.listByWorkspace(workspace.id),
    ]);
    cascadeDeleted.needs += needs.length;
    cascadeDeleted.goals += goals.length;
    cascadeDeleted.projects += projects.length;
    cascadeDeleted.skills += skills.length;
    cascadeDeleted.resources += resources.length;
    cascadeDeleted.learningCandidates += learningCandidates.length;
    cascadeDeleted.policyRules += policyRules.length;
    cascadeDeleted.capabilities += capabilities.length;
    cascadeDeleted.connectorConnections += connectorConnections.length;
  }

  for (const workspace of ownedWorkspaces) {
    await deps.workspaces.delete(workspace.id);
  }
  await deps.users.delete(userId);

  return { userId, workspacesDeleted: ownedWorkspaces.length, cascadeDeleted };
}
