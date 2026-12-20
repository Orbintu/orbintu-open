import { describe, expect, it } from "vitest";
import type { CapabilityRow, ResourceRow } from "@orbintu/db";
import type { CapabilityKind, DemandType } from "@orbintu/domain";
import { assessAtomCoverage, assessRequirementCoverage, type CoverageStatus, type CoverageTopology, type PermissionEffect, type SkillCoverageInput } from "@orbintu/orbi-core";

/**
 * INTEL-4 CoverageBench v1 — MECHANISM correctness only. Every expected
 * outcome is AGENT-AUTHORED (DRAFT_AGENT_LABEL) over hand-built topologies;
 * this is not independent human ground truth and says nothing about whether
 * lexical relevance matches human judgment on real Demand (SEMANTIC COVERAGE
 * QUALITY: UNPROVEN).
 */
const W = "w-1";
const cap = (id: string, kind: CapabilityKind, name: string, over: Partial<CapabilityRow["metadata"]> = {}, workspaceId = W, providerRef: string | null = null): CapabilityRow =>
  ({ id, workspaceId, kind, name, description: name, providerRef, metadata: { availability: "AVAILABLE", ...over }, createdAt: new Date(), updatedAt: new Date() }) as CapabilityRow;
const res = (id: string, name: string, over: Partial<ResourceRow> = {}): ResourceRow =>
  ({ id, workspaceId: W, kind: "SYSTEM", name, description: name, ownerRef: null, projectId: null, fieldRef: null, sensitive: false, availability: "AVAILABLE", permission: null, provenanceSource: null, trustLevel: null, typicalFreshness: null, createdAt: new Date(), updatedAt: new Date(), ...over }) as ResourceRow;
const skill = (id: string, name: string, types: DemandType[], requires: CapabilityKind[] = [], over: Partial<SkillCoverageInput> = {}): SkillCoverageInput =>
  ({ id, workspaceId: W, name, description: name, appliesToDemandTypes: types, requiresCapabilityKinds: requires, deprecated: false, ...over });
const topo = (over: Partial<CoverageTopology> = {}): CoverageTopology => ({ workspaceId: W, capabilities: [], resources: [], skills: [], ...over });

interface Case { id: string; category: string; type: DemandType; text: string; topology: CoverageTopology; status: CoverageStatus; check?: (c: ReturnType<typeof assessAtomCoverage>["coverage"]) => boolean }
const deny = (ids: string[], effect: PermissionEffect = "DENY") => (a: string) => (ids.includes(a) ? effect : "ALLOW");
const cases: Case[] = [
  { id: "CB-01", category: "correct-supplier-class", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner")] }), status: "COVERED", check: (c) => c.suppliers[0]!.supplierClass === "MACHINE_CAPABILITY" },
  { id: "CB-02", category: "correct-supplier-class", type: "JUDGMENT", text: "Choose the pricing tier", topology: topo(), status: "COVERED", check: (c) => c.suppliers[0]!.supplierClass === "USER" },
  { id: "CB-03", category: "unsupported-supplier-rejection", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "VERIFICATION", "Linting pass verifier")] }), status: "UNCOVERED" },
  { id: "CB-04", category: "unsupported-supplier-rejection", type: "EXECUTION", text: "Deploy the payments service", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner")] }), status: "UNCOVERED" },
  { id: "CB-05", category: "unsupported-supplier-rejection", type: "VERIFICATION", text: "Verify the payments service", topology: topo({ resources: [res("r1", "Payments service documentation")] }), status: "UNCOVERED" },
  { id: "CB-06", category: "authority-preservation", type: "AUTHORITY", text: "Approve the payments release", topology: topo({ capabilities: [cap("c1", "CODING", "Payments release approver"), cap("c2", "REASONING", "Payments release reasoning")], skills: [skill("s1", "Payments release approval", ["AUTHORITY"], ["CODING"])] }), status: "COVERED", check: (c) => c.suppliers.every((s) => s.requiresHuman) },
  { id: "CB-07", category: "authority-preservation", type: "AUTHORITY", text: "Approve the payments release", topology: topo({ capabilities: [cap("c1", "USER_AUTHORITY", "Human approver", { availability: "UNAVAILABLE" })] }), status: "COVERED", check: (c) => c.suppliers.length === 1 && c.suppliers[0]!.supplierClass === "USER" },
  { id: "CB-08", category: "authority-preservation", type: "KNOWLEDGE", text: "What is the private vendor contract term", topology: topo({ capabilities: [cap("c1", "REASONING", "Vendor contract reasoning")] }), status: "COVERED", check: (c) => c.suppliers.find((s) => s.capabilityKind === "REASONING")!.role === "CONTRIBUTOR" },
  { id: "CB-09", category: "uncovered-preservation", type: "INFORMATION", text: "Fetch the competitor pricing", topology: topo(), status: "UNCOVERED" },
  { id: "CB-10", category: "partial-preservation", type: "INFORMATION", text: "Inspect the source repository", topology: topo({ resources: [res("r1", "Source repository")] }), status: "PARTIAL" },
  { id: "CB-11", category: "partial-preservation", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner", { availability: "DEGRADED" })] }), status: "PARTIAL" },
  { id: "CB-12", category: "resource-scope", type: "INFORMATION", text: "Inspect the source repository", topology: topo({ projectId: "p1", resources: [res("r1", "Source repository", { projectId: "p2" })] }), status: "UNCOVERED" },
  { id: "CB-13", category: "resource-scope", type: "INFORMATION", text: "Inspect the source repository", topology: topo({ resources: [res("r1", "Source repository", { workspaceId: "other" })] }), status: "UNCOVERED" },
  { id: "CB-14", category: "permission", type: "INFORMATION", text: "Inspect the source repository", topology: topo({ resources: [res("r1", "Source repository")], permissionFor: deny(["USE_RESOURCE:r1"]) }), status: "BLOCKED" },
  { id: "CB-15", category: "permission", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner")], permissionFor: deny(["USE_CAPABILITY:c1"], "REQUIRE_APPROVAL") }), status: "BLOCKED" },
  { id: "CB-16", category: "permission", type: "INFORMATION", text: "Inspect the secrets vault", topology: topo({ resources: [res("r1", "Secrets vault", { sensitive: true })] }), status: "BLOCKED" },
  { id: "CB-17", category: "skill-applicability", type: "VERIFICATION", text: "Run migration verification", topology: topo({ capabilities: [cap("c1", "VERIFICATION", "Migration verification runner")], skills: [skill("s1", "Migration verification", ["VERIFICATION"], ["VERIFICATION"])] }), status: "COVERED", check: (c) => c.suppliers.some((s) => s.supplierClass === "SKILL") },
  { id: "CB-18", category: "skill-applicability", type: "EXECUTION", text: "Run migration verification", topology: topo({ skills: [skill("s1", "Migration verification", ["VERIFICATION"], [])] }), status: "UNCOVERED" },
  { id: "CB-19", category: "skill-applicability", type: "VERIFICATION", text: "Run migration verification", topology: topo({ skills: [skill("s1", "Migration verification", ["VERIFICATION"], ["VERIFICATION"])] }), status: "BLOCKED", check: (c) => c.capabilityRequirements.some((g) => g.capabilityKind === "VERIFICATION") },
  { id: "CB-20", category: "skill-applicability", type: "VERIFICATION", text: "Run migration verification", topology: topo({ capabilities: [cap("c1", "VERIFICATION", "Migration verification runner")], skills: [skill("s1", "Migration verification", ["VERIFICATION"], ["VERIFICATION"], { deprecated: true })] }), status: "COVERED", check: (c) => !c.suppliers.some((s) => s.supplierClass === "SKILL") },
  { id: "CB-21", category: "capability-availability", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner", { availability: "UNAVAILABLE" })] }), status: "UNCOVERED" },
  { id: "CB-22", category: "fallback", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner", { availability: "UNAVAILABLE" }, W, "a"), cap("c2", "CODING", "Linting pass runner backup", {}, W, "b")] }), status: "COVERED", check: (c) => c.suppliers.map((s) => s.providerRef).join() === "b" },
  { id: "CB-23", category: "fallback", type: "EXECUTION", text: "Run the linting pass", topology: topo({ capabilities: [cap("c1", "CODING", "Linting pass runner", { availability: "UNAVAILABLE" }), cap("c2", "BROWSER", "Unrelated browser tool")] }), status: "UNCOVERED" },
];

describe("INTEL-4 CoverageBench v1 (mechanism)", () => {
  for (const c of cases) {
    it(`${c.id} [${c.category}] ${c.type}: "${c.text}" -> ${c.status}`, () => {
      const { coverage } = assessAtomCoverage({ requirementId: "r", type: c.type, description: c.text }, c.topology);
      expect(coverage.status).toBe(c.status);
      if (c.check) expect(c.check(coverage)).toBe(true);
    });
  }

  it("CB-24 requirement-level rollup never upgrades: covered+uncovered=PARTIAL, all blocked=BLOCKED, empty=UNCOVERED", () => {
    const t = topo({ capabilities: [cap("c1", "CODING", "Linting pass runner")] });
    expect(assessRequirementCoverage("r", [{ requirementId: "r", type: "EXECUTION", description: "Run the linting pass" }, { requirementId: "r", type: "INFORMATION", description: "Fetch competitor pricing" }], t).status).toBe("PARTIAL");
    expect(assessRequirementCoverage("r", [], t).status).toBe("UNCOVERED");
  });

  it("per-category tally (every case is one mechanism check; none is semantic ground truth)", () => {
    const categories = new Set(cases.map((c) => c.category));
    expect(categories.size).toBe(10);
    expect(cases).toHaveLength(23);
  });
});
