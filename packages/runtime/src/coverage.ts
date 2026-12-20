import type { CapabilityRepository, NeedRow, PolicyRuleRepository, RequirementRow, ResourceRepository, SkillRepository, WorkRepository } from "@orbintu/db";
import { CapabilityKindSchema, DemandTypeSchema, type CapabilityKind, type DemandType } from "@orbintu/domain";
import {
  assessRequirementCoverage, type BridgeArtifact, type CoverageSourceKind, type CoverageTopology, type DemandInput, type DemandProposal, type PermissionEffect,
  type RBIPort, type RBIProposal, type RequirementCoverage, type SkillCoverageInput, type SupplierClass,
} from "@orbintu/orbi-core";
import { evaluatePolicy } from "@orbintu/policies";
import { compileDemandProposals } from "@orbintu/work-compiler";
import { findSourceResource } from "./real-resources.js";
import { planSource, selectTruthEntry } from "./truth.js";
import type { TruthRegistryEntry, WorkspaceTruthConfig } from "./truth.js";

/**
 * INTEL-4 — runtime side of B. Loads the real, workspace-scoped topology
 * (capabilities, resources, Skills, Policy Charter), derives the Demand B
 * must cover, and returns the typed coverage to O through the existing
 * RBIPort/CoverageReport contract. Coverage is DERIVED state: it is
 * deterministically recomputed from canonical topology + Demand each
 * time (never stored), so it cannot go stale when a capability,
 * permission or Skill changes. B here never retrieves truth, verifies,
 * forms Work or executes anything.
 */
export interface CoverageDeps {
  skills: Pick<SkillRepository, "listByWorkspace">;
  resources: Pick<ResourceRepository, "listByWorkspace">;
  capabilities: Pick<CapabilityRepository, "listByWorkspace">;
  policyRules: Pick<PolicyRuleRepository, "listByWorkspace">;
  work: Pick<WorkRepository, "listDemandAtomsByRequirement">;
}

function toSkillInput(row: { id: string; workspaceId: string; name: string; description: string; appliesToDemandTypes: string[] | null; requiresCapabilityKinds: string[] | null; deprecated: boolean }): SkillCoverageInput {
  return {
    id: row.id, workspaceId: row.workspaceId, name: row.name, description: row.description, deprecated: row.deprecated,
    appliesToDemandTypes: (row.appliesToDemandTypes ?? []).flatMap((t) => { const p = DemandTypeSchema.safeParse(t); return p.success ? [p.data as DemandType] : []; }),
    requiresCapabilityKinds: (row.requiresCapabilityKinds ?? []).flatMap((k) => { const p = CapabilityKindSchema.safeParse(k); return p.success ? [p.data as CapabilityKind] : []; }),
  };
}

export async function loadCoverageTopology(deps: CoverageDeps, workspaceId: string, projectId: string | null | undefined, truth?: WorkspaceTruthConfig): Promise<CoverageTopology> {
  const [capabilities, resources, skills, rules] = await Promise.all([
    deps.capabilities.listByWorkspace(workspaceId),
    deps.resources.listByWorkspace(workspaceId),
    deps.skills.listByWorkspace(workspaceId),
    deps.policyRules.listByWorkspace(workspaceId, { activeOnly: true }),
  ]);
  const policyRules = rules.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) as unknown as Parameters<typeof evaluatePolicy>[0];
  return {
    workspaceId, projectId, capabilities, resources, skills: skills.map(toSkillInput),
    permissionFor: (appliesTo) => evaluatePolicy(policyRules, { appliesTo }).effect as PermissionEffect,
    truthBindingFor: truth
      ? (description, demandType) => {
          // REAL-3: the same words can name an observation or an execution; the Demand's type decides which registered entry is even eligible.
          const executing = demandType === "EXECUTION";
          const entry = selectTruthEntry(executing ? "EXECUTE" : "OBSERVE", truth.entries, truth.available, description);
          if (!entry) return undefined;
          if (executing) {
            const command = entry.scope ? truth.available.buildTest?.commands[entry.scope] : undefined;
            return { entryId: entry.id, kind: entry.kind, scope: entry.scope, sourceAvailable: !!command, ...(command ? {} : { unavailableReason: "no registered command for this entry" }) };
          }
          const plan = planSource({ requirementId: "coverage", question: description, kind: entry.kind, requiresCurrentState: true, scope: entry.scope, ...(entry.surface ? { surface: entry.surface } : {}) }, truth.available);
          // REAL-2: when the source is materialized as a Resource in THIS workspace/project, B ties its choice to that Resource and respects its availability.
          const sourceKind = plan.kind === "SELECTED_SOURCE" ? plan.source : undefined;
          const resource = sourceKind && entry.surface !== "SANDBOX" ? findSourceResource(resources, workspaceId, projectId, sourceKind, entry.scope) : undefined;
          const resourceDown = resource?.availability === "UNAVAILABLE";
          return {
            entryId: entry.id, kind: entry.kind, scope: entry.scope,
            sourceAvailable: plan.kind === "SELECTED_SOURCE" && !resourceDown,
            ...(resource ? { resourceRef: resource.id } : {}),
            ...(plan.kind !== "SELECTED_SOURCE" ? { unavailableReason: plan.reason } : resourceDown ? { unavailableReason: `Resource "${resource!.name}" is UNAVAILABLE` } : {}),
          };
        }
      : undefined,
  };
}

/** Where B's Demand comes from: the requirement's persisted unsatisfied DemandAtoms if Work already formed them, else R's own already-produced demandProposals compiled by the Work Compiler's validator (never persisted here — persisting Demand as Work is the Work Compiler's MSI-gated act). */
export interface DemandSource { proposals?: readonly DemandProposal[] }

export async function resolveUnresolvedDemand(deps: Pick<CoverageDeps, "work">, requirementId: string, source: DemandSource): Promise<DemandInput[]> {
  const persisted = (await deps.work.listDemandAtomsByRequirement(requirementId)).filter((a) => !a.satisfied);
  if (persisted.length > 0) return persisted.map((a) => ({ id: a.id, requirementId, type: a.type, description: a.description }));
  if (!source.proposals || source.proposals.length === 0) return [];
  // allowAuthorityDemand: an AUTHORITY *demand* is a need for the user's grant, not a grant; B must see it (and can only route it to a human). Work formation still applies the Work Compiler's own stricter default.
  return compileDemandProposals(source.proposals, { allowAuthorityDemand: true }).demandAtoms.map((a) => ({ requirementId, type: a.type, description: a.description }));
}

const SOURCE_KIND: Record<SupplierClass, CoverageSourceKind> = { USER: "HUMAN", HUMAN_CAPABILITY: "HUMAN", MACHINE_CAPABILITY: "MACHINE", REGISTERED_COMMAND: "MACHINE", I_SOURCE: "SYSTEM", SKILL: "SKILL", RESOURCE: "RESOURCE" };

export function coverageToArtifact(coverage: RequirementCoverage): BridgeArtifact {
  const matches = coverage.atoms.flatMap((a) => a.suppliers.filter((s) => s.role === "SUPPLIER" && s.usability !== "BLOCKED").map((s) => ({ kind: "CAPABILITY_MATCH" as const, sourceKind: SOURCE_KIND[s.supplierClass], sourceRef: s.ref, description: `[${a.demandType}] ${s.label}: ${s.reason}` })));
  return {
    kind: "COVERAGE_REPORT",
    summary: `${coverage.status}: ${coverage.summary}`,
    matches,
    gaps: coverage.atoms.filter((a) => a.status !== "COVERED").map((a) => ({ kind: "COVERAGE_GAP" as const, description: `[${a.demandType}] ${a.description}`, reason: `${a.status}: ${a.reason}` })),
    unknowns: [],
    selectedSkills: coverage.atoms.flatMap((a) => a.suppliers.filter((s) => s.supplierClass === "SKILL" && s.role === "SUPPLIER").map((s) => ({ kind: "SELECTED_SKILL" as const, skillRef: s.ref, rationale: s.reason }))),
    resourceLinks: coverage.atoms.flatMap((a) => a.suppliers.filter((s) => s.supplierClass === "RESOURCE").map((s) => ({ kind: "RESOURCE_LINK" as const, resourceRef: s.ref, rationale: s.reason }))),
    capabilityRequirements: coverage.atoms.flatMap((a) => a.capabilityRequirements.map((g) => ({ kind: "CAPABILITY_REQUIREMENT" as const, capabilityKind: g.capabilityKind, description: g.description }))),
    dependencies: [],
  };
}

export interface CoveragePortDeps extends CoverageDeps {
  need: NeedRow;
  requirement: RequirementRow;
  demand: DemandSource;
  truth?: WorkspaceTruthConfig;
  /** Receives every computed coverage — the runtime's channel for returning B's result to shared/O-visible state. */
  onCoverage?: (coverage: RequirementCoverage) => void;
}

export function createCoveragePort(deps: CoveragePortDeps): RBIPort {
  return {
    async run(): Promise<RBIProposal> {
      const demands = await resolveUnresolvedDemand(deps, deps.requirement.id, deps.demand);
      const topology = await loadCoverageTopology(deps, deps.need.workspaceId, deps.need.projectId, deps.truth);
      const coverage = assessRequirementCoverage(deps.requirement.id, demands, topology);
      deps.onCoverage?.(coverage);
      const artifact = coverageToArtifact(coverage);
      return { summary: `${coverage.status}: ${coverage.summary}`, payload: { artifact, coverage, providerName: "COVERAGE" } };
    },
  };
}
