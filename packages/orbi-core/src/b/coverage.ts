import type { CapabilityRow, ResourceRow } from "@orbintu/db";
import type { CapabilityKind, DemandType } from "@orbintu/domain";

/**
 * INTEL-4 — B Coverage Intelligence: a pure, deterministic assessment of
 * WHAT CAN SUPPLY each unresolved Demand atom, over the caller-supplied
 * real topology. B identifies suppliers; it never retrieves truth
 * (I), never verifies, never forms Work, never executes anything, and
 * never grants permission — it only *reads* permission decisions the
 * caller derived from the real Policy Charter.
 *
 * Relevance between a free-text Demand and a catalog entry is the same
 * naive lexical token-overlap the pre-existing registry provider uses
 * (min token length 4). That is a mechanism, not understanding:
 * semantic coverage quality is UNPROVEN. Structural facts (Demand type,
 * capability kind, availability, workspace, project scope, policy
 * effect, deprecation, prerequisites) are exact.
 *
 * Hard rules encoded here (each has a regression test):
 * - AUTHORITY is only ever supplied by a human/authority source; no
 *   machine capability, Skill or Resource can cover it.
 * - Capability presence != permission: DENY/REQUIRE_APPROVAL/
 *   requiresAuthority/sensitive => BLOCKED, never COVERED.
 * - UNAVAILABLE capabilities never cover; DEGRADED can only PARTIALLY cover.
 * - Nothing outside the request's workspace (or another project's
 *   Resource) ever becomes a candidate.
 * - COVERED is only ever produced from a real supplier relationship.
 */
export type CoverageStatus = "COVERED" | "PARTIAL" | "UNCOVERED" | "BLOCKED";
export type SupplierClass = "USER" | "HUMAN_CAPABILITY" | "MACHINE_CAPABILITY" | "REGISTERED_COMMAND" | "I_SOURCE" | "SKILL" | "RESOURCE";
export type SupplierRole = "SUPPLIER" | "CONTRIBUTOR";
export type SupplierUsability = "USABLE" | "DEGRADED" | "BLOCKED";

export interface SupplierCandidate {
  supplierClass: SupplierClass;
  role: SupplierRole;
  ref: string;
  label: string;
  capabilityKind?: CapabilityKind;
  /** Opaque provider-independent implementer id, only ever a downstream mapping — never part of matching. */
  providerRef?: string;
  usability: SupplierUsability;
  blockedReason?: string;
  requiresHuman: boolean;
  supportingRefs: readonly string[];
  reason: string;
}

export interface CapabilityRequirementGap { capabilityKind: CapabilityKind; description: string }

export interface AtomCoverage {
  demandId?: string;
  requirementId: string;
  demandType: DemandType;
  description: string;
  status: CoverageStatus;
  suppliers: readonly SupplierCandidate[];
  /** Real candidates that exist but cannot be used (permission/approval/sensitivity/deprecation/missing prerequisite/unavailable). Never counted toward coverage. */
  rejected: readonly SupplierCandidate[];
  capabilityRequirements: readonly CapabilityRequirementGap[];
  reason: string;
}

export interface RequirementCoverage {
  requirementId: string;
  status: CoverageStatus;
  atoms: readonly AtomCoverage[];
  crossScopeExcludedCount: number;
  summary: string;
}

export interface DemandInput { id?: string; requirementId: string; type: DemandType; description: string }
export interface SkillCoverageInput {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  appliesToDemandTypes: readonly DemandType[];
  requiresCapabilityKinds: readonly CapabilityKind[];
  deprecated: boolean;
}
export type PermissionEffect = "ALLOW" | "DENY" | "REQUIRE_APPROVAL";
/** A bound, already-registered truth/execution source a Demand description maps to (INTEL-3 registry). B only names it. */
export interface TruthBindingMatch {
  entryId: string; kind: string; scope?: string; sourceAvailable: boolean;
  /** REAL-2: the registered Resource (in this workspace/project) that embodies the source, when one is materialized. */
  resourceRef?: string;
  /** REAL-2: why the source cannot be used (no config, or its Resource is unavailable). */
  unavailableReason?: string;
}

export interface CoverageTopology {
  workspaceId: string;
  projectId?: string | null;
  capabilities: readonly CapabilityRow[];
  resources: readonly ResourceRow[];
  skills: readonly SkillCoverageInput[];
  /** Real permission decision for `USE_CAPABILITY:<id>` / `USE_RESOURCE:<id>` / `USE_SKILL:<id>`, derived by the caller from the Policy Charter. Omitted => ALLOW (silent policy is not a denial). */
  permissionFor?: (appliesTo: string) => PermissionEffect;
  truthBindingFor?: (description: string, demandType?: DemandType) => TruthBindingMatch | undefined;
}

const KINDS_BY_DEMAND: Record<DemandType, readonly CapabilityKind[]> = {
  KNOWLEDGE: [],
  INFORMATION: ["REPOSITORY_READ", "HTTP_RETRIEVAL", "BROWSER"],
  JUDGMENT: ["HUMAN_JUDGMENT"],
  EXECUTION: ["CODING", "REPOSITORY_WRITE", "BROWSER", "HTTP_RETRIEVAL", "REPOSITORY_READ", "OTHER"],
  AUTHORITY: ["USER_AUTHORITY"],
  VERIFICATION: ["VERIFICATION"],
};
const HUMAN_KINDS: ReadonlySet<CapabilityKind> = new Set(["HUMAN_JUDGMENT", "USER_AUTHORITY"]);
/** Human-supplied kinds are satisfied by the workspace's own user, who always exists. */
const USER_SATISFIED_KINDS: ReadonlySet<CapabilityKind> = HUMAN_KINDS;

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3));
}
function relevant(demand: string, candidate: string): boolean {
  const c = tokens(candidate);
  for (const t of tokens(demand)) if (c.has(t)) return true;
  return false;
}

export function assessAtomCoverage(demand: DemandInput, topology: CoverageTopology): { coverage: AtomCoverage; crossScopeExcluded: number } {
  const permission = topology.permissionFor ?? (() => "ALLOW" as const);
  const suppliers: SupplierCandidate[] = [];
  const rejected: SupplierCandidate[] = [];
  const gaps: CapabilityRequirementGap[] = [];
  let crossScopeExcluded = 0;
  const machineAllowed = demand.type !== "AUTHORITY";

  // The human — always a legitimate supplier for KNOWLEDGE/JUDGMENT/AUTHORITY; never a supplier of machine work.
  if (demand.type === "KNOWLEDGE" || demand.type === "JUDGMENT" || demand.type === "AUTHORITY") {
    suppliers.push({
      supplierClass: "USER", role: "SUPPLIER", ref: `user:${topology.workspaceId}`, label: "Workspace user", usability: "USABLE", requiresHuman: true, supportingRefs: [],
      reason: demand.type === "KNOWLEDGE" ? "USER_INFORMATION_REQUIRED: only the user can supply this private knowledge" : demand.type === "JUDGMENT" ? "judgment stays with the user" : "authority can only be granted by the user",
    });
  }

  // Capabilities (registry). Kind is matched exactly; free-text relevance is required for machine kinds.
  const candidateKinds = new Set(KINDS_BY_DEMAND[demand.type]);
  for (const cap of topology.capabilities) {
    if (cap.workspaceId !== topology.workspaceId) { crossScopeExcluded += 1; continue; }
    if (!candidateKinds.has(cap.kind)) continue;
    const human = HUMAN_KINDS.has(cap.kind);
    if (!human && !relevant(demand.description, `${cap.name} ${cap.description}`)) continue;
    const base: Omit<SupplierCandidate, "usability" | "blockedReason" | "reason"> = {
      supplierClass: human ? "HUMAN_CAPABILITY" : "MACHINE_CAPABILITY", role: "SUPPLIER", ref: cap.id, label: cap.name, capabilityKind: cap.kind,
      providerRef: cap.providerRef ?? undefined, requiresHuman: human, supportingRefs: [cap.id],
    };
    const effect = permission(`USE_CAPABILITY:${cap.id}`);
    if (cap.metadata.availability === "UNAVAILABLE") rejected.push({ ...base, usability: "BLOCKED", blockedReason: "capability is UNAVAILABLE", reason: "registered but unavailable" });
    else if (effect === "DENY") rejected.push({ ...base, usability: "BLOCKED", blockedReason: "policy DENY", reason: "permission denied by policy" });
    else if (effect === "REQUIRE_APPROVAL" || (cap.metadata.requiresAuthority === true && !human)) rejected.push({ ...base, usability: "BLOCKED", blockedReason: "approval required", reason: "usable only after explicit approval" });
    else suppliers.push({ ...base, usability: cap.metadata.availability === "DEGRADED" ? "DEGRADED" : "USABLE", reason: `capability kind ${cap.kind} matches ${demand.type}` });
  }

  // Registered truth/execution binding (INTEL-3): B only names the source, never runs it.
  const binding = topology.truthBindingFor?.(demand.description, demand.type);
  if (binding && machineAllowed) {
    const label = `${binding.kind} binding "${binding.entryId}"`;
    if ((demand.type === "INFORMATION" || demand.type === "VERIFICATION") && ["BUILD", "TEST", "REPO_STATE", "FILE_CONTENT", "FILE_STATE", "DESIGN_INTENT"].includes(binding.kind)) {
      (binding.sourceAvailable ? suppliers : rejected).push({ supplierClass: "I_SOURCE", role: "SUPPLIER", ref: `truth:${binding.entryId}`, label, usability: binding.sourceAvailable ? "USABLE" : "BLOCKED", blockedReason: binding.sourceAvailable ? undefined : (binding.unavailableReason ?? "registered binding has no available source"), requiresHuman: false, supportingRefs: binding.resourceRef ? [binding.resourceRef] : [], reason: "existing I truth source can establish this; B does not run it" });
    } else if (demand.type === "EXECUTION" && (binding.kind === "BUILD" || binding.kind === "TEST")) {
      (binding.sourceAvailable ? suppliers : rejected).push({ supplierClass: "REGISTERED_COMMAND", role: "SUPPLIER", ref: `command:${binding.scope ?? binding.entryId}`, label, usability: binding.sourceAvailable ? "USABLE" : "BLOCKED", blockedReason: binding.sourceAvailable ? undefined : (binding.unavailableReason ?? "registered command is not available"), requiresHuman: false, supportingRefs: binding.resourceRef ? [binding.resourceRef] : [], reason: "registered bounded command; B does not execute it" });
    }
  }

  // Resources: topology only ("where it lives"). They locate; they never establish truth, verify or execute — so a non-human Resource can only ever be a CONTRIBUTOR to an INFORMATION Demand, and never covers VERIFICATION/EXECUTION. Project-scoped Resources of another project never qualify.
  if (demand.type === "INFORMATION" || demand.type === "KNOWLEDGE" || demand.type === "JUDGMENT") {
    for (const res of topology.resources) {
      if (res.workspaceId !== topology.workspaceId) { crossScopeExcluded += 1; continue; }
      if (res.projectId && topology.projectId && res.projectId !== topology.projectId) { crossScopeExcluded += 1; continue; }
      if (!relevant(demand.description, `${res.name} ${res.description}`)) continue;
      const human = res.kind === "HUMAN";
      if (!human && demand.type !== "INFORMATION") continue;
      const base = { supplierClass: "RESOURCE" as const, role: (human ? "SUPPLIER" : "CONTRIBUTOR") as SupplierRole, ref: res.id, label: res.name, requiresHuman: human, supportingRefs: [res.id] };
      const effect = permission(`USE_RESOURCE:${res.id}`);
      if (res.availability === "UNAVAILABLE") rejected.push({ ...base, usability: "BLOCKED", blockedReason: "resource is UNAVAILABLE", reason: "registered but unavailable" });
      else if (effect === "DENY") rejected.push({ ...base, usability: "BLOCKED", blockedReason: "policy DENY", reason: "permission denied by policy" });
      else if (effect === "REQUIRE_APPROVAL") rejected.push({ ...base, usability: "BLOCKED", blockedReason: "approval required", reason: "usable only after explicit approval" });
      else if (res.sensitive) rejected.push({ ...base, usability: "BLOCKED", blockedReason: "sensitive resource requires explicit allowance", reason: "sensitive resources never activate by default" });
      else suppliers.push({ ...base, usability: res.availability === "DEGRADED" ? "DEGRADED" : "USABLE", reason: `${res.kind} resource located; B identifies the link, I establishes the truth` });
    }
  }

  // Skills: procedural intelligence, only when applicable, not deprecated and prerequisites hold.
  if (machineAllowed) {
    const usableKinds = new Set<CapabilityKind>(USER_SATISFIED_KINDS);
    for (const cap of topology.capabilities) {
      if (cap.workspaceId === topology.workspaceId && cap.metadata.availability !== "UNAVAILABLE" && permission(`USE_CAPABILITY:${cap.id}`) === "ALLOW") usableKinds.add(cap.kind);
    }
    for (const skill of topology.skills) {
      if (skill.workspaceId !== topology.workspaceId) { crossScopeExcluded += 1; continue; }
      if (!skill.appliesToDemandTypes.includes(demand.type)) continue;
      if (!relevant(demand.description, `${skill.name} ${skill.description}`)) continue;
      const base = { supplierClass: "SKILL" as const, ref: skill.id, label: skill.name, requiresHuman: false, supportingRefs: [skill.id] };
      const effect = permission(`USE_SKILL:${skill.id}`);
      const missing = skill.requiresCapabilityKinds.filter((k) => !usableKinds.has(k));
      if (skill.deprecated) rejected.push({ ...base, role: "SUPPLIER", usability: "BLOCKED", blockedReason: "Skill is deprecated", reason: "deprecated Skills are never selected" });
      else if (effect !== "ALLOW") rejected.push({ ...base, role: "SUPPLIER", usability: "BLOCKED", blockedReason: effect === "DENY" ? "policy DENY" : "approval required", reason: "Skill use not permitted" });
      else if (missing.length > 0) {
        rejected.push({ ...base, role: "SUPPLIER", usability: "BLOCKED", blockedReason: `missing capability: ${missing.join(", ")}`, reason: "Skill prerequisites are not satisfiable" });
        for (const k of missing) gaps.push({ capabilityKind: k, description: `Skill "${skill.name}" needs ${k} to run` });
      } else {
        // A Skill with no declared prerequisites names a procedure but no doer: it can inform, not cover.
        suppliers.push({ ...base, role: skill.requiresCapabilityKinds.length > 0 ? "SUPPLIER" : "CONTRIBUTOR", usability: "USABLE", reason: "applicable Skill with satisfiable prerequisites" });
      }
    }
  }

  // Model reasoning may contribute to KNOWLEDGE/JUDGMENT but can never make them (or AUTHORITY) covered by itself.
  if (demand.type === "KNOWLEDGE" || demand.type === "JUDGMENT") {
    for (const cap of topology.capabilities) {
      if (cap.workspaceId !== topology.workspaceId || cap.kind !== "REASONING" || cap.metadata.availability === "UNAVAILABLE") continue;
      suppliers.push({ supplierClass: "MACHINE_CAPABILITY", role: "CONTRIBUTOR", ref: cap.id, label: cap.name, capabilityKind: "REASONING", providerRef: cap.providerRef ?? undefined, usability: "USABLE", requiresHuman: false, supportingRefs: [cap.id], reason: "model reasoning may assist; it is not authority, private knowledge or the human's judgment" });
    }
  }

  const covering = suppliers.filter((s) => s.role === "SUPPLIER");
  let status: CoverageStatus;
  let reason: string;
  if (covering.some((s) => s.usability === "USABLE")) { status = "COVERED"; reason = "a real, permitted, available supplier exists"; }
  else if (covering.some((s) => s.usability === "DEGRADED")) { status = "PARTIAL"; reason = "only degraded suppliers exist"; }
  else if (demand.type === "INFORMATION" && suppliers.some((s) => s.supplierClass === "RESOURCE" && s.usability !== "BLOCKED")) { status = "PARTIAL"; reason = "the relevant Resource is located, but no bound truth source can establish the information"; }
  else if (rejected.some((r) => !(r.blockedReason ?? "").includes("UNAVAILABLE"))) { status = "BLOCKED"; reason = "suppliers exist but none is permitted/usable (permission, approval, sensitivity, deprecation or unmet prerequisite)"; }
  else { status = "UNCOVERED"; reason = "no supplier exists in the authorized topology"; }

  if (status === "UNCOVERED" || status === "BLOCKED" || status === "PARTIAL") {
    if (gaps.length === 0 && demand.type !== "AUTHORITY") {
      gaps.push({ capabilityKind: demand.type === "VERIFICATION" ? "VERIFICATION" : demand.type === "JUDGMENT" ? "HUMAN_JUDGMENT" : "OTHER", description: `${demand.type} capability needed: ${demand.description}` });
    }
  }

  return {
    crossScopeExcluded,
    coverage: { demandId: demand.id, requirementId: demand.requirementId, demandType: demand.type, description: demand.description, status, suppliers, rejected, capabilityRequirements: gaps, reason },
  };
}

/** Never optimistic: COVERED only when every atom is COVERED; any covered/partial atom beside a gap is PARTIAL. */
export function assessRequirementCoverage(requirementId: string, demands: readonly DemandInput[], topology: CoverageTopology): RequirementCoverage {
  const results = demands.map((d) => assessAtomCoverage(d, topology));
  const atoms = results.map((r) => r.coverage);
  const crossScopeExcludedCount = results.reduce((n, r) => n + r.crossScopeExcluded, 0);
  let status: CoverageStatus;
  if (atoms.length === 0) status = "UNCOVERED";
  else if (atoms.every((a) => a.status === "COVERED")) status = "COVERED";
  else if (atoms.some((a) => a.status === "COVERED" || a.status === "PARTIAL")) status = "PARTIAL";
  else if (atoms.some((a) => a.status === "BLOCKED")) status = "BLOCKED";
  else status = "UNCOVERED";
  const count = (s: CoverageStatus) => atoms.filter((a) => a.status === s).length;
  return { requirementId, status, atoms, crossScopeExcludedCount, summary: atoms.length === 0 ? "no Demand atoms to cover" : `${count("COVERED")} covered, ${count("PARTIAL")} partial, ${count("BLOCKED")} blocked, ${count("UNCOVERED")} uncovered of ${atoms.length}` };
}
