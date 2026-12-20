import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { createNoProviderReasoningProvider } from "@orbintu/model-gateway";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { createFakeInspectionPlanningPort } from "@orbintu/ntu-core/testing";
import { formWork } from "../src/index.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const APPS_WEB_ROOT = path.join(REPO_ROOT, "apps/web");

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  workspaceId = (await seedWorkspace(dbHandle.sql)).workspaceId;
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

function providerReturning(content: string): ReasoningProvider {
  return { name: "test-provider", async reason() { return { content }; } };
}

function deps(reasoningProvider: ReasoningProvider) {
  return {
    needs: repos.needs,
    requirements: repos.requirements,
    evidence: repos.evidence,
    work: repos.work,
    taskCapsules: repos.taskCapsules,
    ntuRuns: repos.ntuRuns,
    decisionQueue: repos.decisionQueue,
    openLoops: repos.openLoops,
    reasoningProvider,
  };
}

describe("formWork — RR-07 real FORM_WORK handoff (compileDemandProposals -> allocateWorkOwner -> compileWork -> TaskCapsule)", () => {
  it("with no live provider, honestly forms no Work and reports resolved: false", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Fix the login bug", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Login must succeed after a password reset", status: "UNSATISFIED" });

    const result = await formWork(deps(createNoProviderReasoningProvider()), need.id, requirement.id);

    expect(result.resolved).toBe(false);
    expect(result.demandAtoms).toHaveLength(0);
    expect(result.taskCapsules).toHaveLength(0);
  });

  it("compiles real DemandAtom/WorkNode rows from R's real demandProposals, and creates a real TaskCapsule for every machine-owned WorkNode", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Fix the login bug", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Login must succeed after a password reset", status: "UNSATISFIED" });
    const provider = providerReturning(
      JSON.stringify({
        kind: "UNDERSTANDING",
        summary: "Needs a real check of the auth callback config",
        demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "INFORMATION", description: "Inspect the auth callback URL configuration" }],
      }),
    );

    const result = await formWork(deps(provider), need.id, requirement.id);

    expect(result.resolved).toBe(true);
    expect(result.demandAtoms).toHaveLength(1);
    expect(result.workNodes).toHaveLength(1);
    // INFORMATION with no reported coverage defaults to NTU (allocateWorkOwner's own Rule 3) — a real TaskCapsule is created for it.
    expect(result.workNodes[0]!.owner).toBe("NTU");
    expect(result.taskCapsules).toHaveLength(1);
    expect(result.taskCapsules[0]!.title).toBe("Inspect the auth callback URL configuration");

    const persistedNodes = await repos.work.listWorkNodesByRequirement(requirement.id);
    expect(persistedNodes).toHaveLength(1);
  });

  it("a JUDGMENT demand proposal defaults to USER ownership — no TaskCapsule is created for it", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Decide the pricing model", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "A pricing model must be chosen", status: "UNSATISFIED" });
    const provider = providerReturning(
      JSON.stringify({
        kind: "UNDERSTANDING",
        summary: "This is a real judgment call",
        demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "JUDGMENT", description: "Choose between flat-rate and usage-based pricing" }],
      }),
    );

    const result = await formWork(deps(provider), need.id, requirement.id);

    expect(result.workNodes[0]!.owner).toBe("USER");
    expect(result.taskCapsules).toHaveLength(0);
  });

  it("RR-09: a USER-owned WorkNode is routed to a real DecisionQueueEntry, never silently discarded", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Decide the pricing model", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "A pricing model must be chosen", status: "UNSATISFIED" });
    const provider = providerReturning(
      JSON.stringify({
        kind: "UNDERSTANDING",
        summary: "x",
        demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "JUDGMENT", description: "Choose between flat-rate and usage-based pricing" }],
      }),
    );

    const result = await formWork(deps(provider), need.id, requirement.id);

    expect(result.routing).toHaveLength(1);
    const routed = result.routing[0]!;
    expect(routed.owner).toBe("USER");
    if (routed.owner === "USER" || routed.owner === "SHARED") {
      const pending = await repos.decisionQueue.listPending(workspaceId);
      expect(pending.map((entry) => entry.id)).toContain(routed.decisionQueueEntryId);
    }
  });

  it("RR-09: a real DecisionQueueEntry for a CRITICAL Requirement's Work is HIGH urgency and not batchable — never guessed", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Decide something critical", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "A critical decision must be made", status: "UNSATISFIED", criticality: "CRITICAL" });
    const provider = providerReturning(
      JSON.stringify({ kind: "UNDERSTANDING", summary: "x", demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "JUDGMENT", description: "Make the critical call" }] }),
    );

    const result = await formWork(deps(provider), need.id, requirement.id);
    const routed = result.routing[0]!;
    expect(routed.owner).toBe("USER");
    if (routed.owner === "USER" || routed.owner === "SHARED") {
      const pending = await repos.decisionQueue.listPending(workspaceId);
      const entry = pending.find((e) => e.id === routed.decisionQueueEntryId)!;
      expect(entry.urgency).toBe("HIGH");
      expect(entry.canBeBatched).toBe(false);
    }
  });

  it("RR-08: with a real authorizedRoot, an NTU-owned WorkNode's TaskCapsule is automatically dispatched within the same formWork call", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Get the app ready for release", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build script must exist", status: "UNSATISFIED" });
    // ORBI's provider answers ONLY ORBI cognition (Work formation's demandProposals). It must never be asked for NTU's inspection plan — if it is, the test fails loudly.
    const orbiPrompts: string[] = [];
    const provider: ReasoningProvider = {
      name: "scripted",
      async reason(request) {
        orbiPrompts.push(request.prompt);
        if (request.prompt.includes("INSPECTION_ACTION_PLAN")) throw new Error("ORBI's reasoning provider was asked to plan NTU execution");
        return {
          content: JSON.stringify({
            kind: "UNDERSTANDING",
            summary: "x",
            demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "INFORMATION", description: "Inspect the build script" }],
          }),
        };
      },
    };
    // NTU's own planner is injected separately (TEST ONLY fixture): NTU planning is not ORBI's model supply.
    const ntuPlanning = createFakeInspectionPlanningPort({ kind: "INSPECTION_ACTION_PLAN", actions: [{ kind: "READ_FILE", path: "package.json" }] });

    const result = await formWork({ ...deps(provider), authorizedRoot: APPS_WEB_ROOT, ntuPlanning }, need.id, requirement.id);

    const routed = result.routing[0]!;
    expect(routed.owner).toBe("NTU");
    if (routed.owner === "NTU") {
      expect(routed.dispatch?.kind).toBe("COMPLETED");
    }
    const evidence = await repos.evidence.listBySubject("REQUIREMENT", requirement.id);
    expect(evidence.length).toBeGreaterThan(0);
  });

  it("NTU decoupling: with a real authorizedRoot but NO NTU planning provider, the capsule resolves NO_PLAN and ORBI's reasoning provider is never consulted for NTU", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Get the app ready for release", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build script must exist", status: "UNSATISFIED" });
    const prompts: string[] = [];
    const provider: ReasoningProvider = {
      name: "scripted",
      async reason(request) {
        prompts.push(request.prompt);
        return { content: JSON.stringify({ kind: "UNDERSTANDING", summary: "x", demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "INFORMATION", description: "Inspect the build script" }] }) };
      },
    };

    const result = await formWork({ ...deps(provider), authorizedRoot: APPS_WEB_ROOT }, need.id, requirement.id);

    const routed = result.routing[0]!;
    expect(routed.owner).toBe("NTU");
    if (routed.owner === "NTU") expect(routed.dispatch).toMatchObject({ kind: "NO_PLAN", reason: "NO_NTU_PLANNING_PROVIDER" });
    expect(prompts.some((p) => p.includes("INSPECTION_ACTION_PLAN"))).toBe(false);
    expect(await repos.evidence.listBySubject("REQUIREMENT", requirement.id)).toEqual([]);
  });

  it("respects MSI — a Requirement that is not ready for work never gets real Work compiled, even with real demandProposals", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Already verified", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Something already verified", status: "VERIFIED" });
    const provider = providerReturning(
      JSON.stringify({ kind: "UNDERSTANDING", summary: "x", demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "INFORMATION", description: "x" }] }),
    );

    await expect(formWork(deps(provider), need.id, requirement.id)).rejects.toThrow();
  });

  it("RR-13: records a real ProviderInvocation for the R call this makes, when the caller supplies providerInvocations", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Fix the login bug", status: "UNDERSTANDING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Login must succeed after a password reset", status: "UNSATISFIED" });
    const provider = providerReturning(
      JSON.stringify({ kind: "UNDERSTANDING", summary: "x", demandProposals: [{ kind: "DEMAND_PROPOSAL", demandType: "INFORMATION", description: "x" }] }),
    );

    await formWork({ ...deps(provider), providerInvocations: repos.providerInvocations }, need.id, requirement.id);

    const recent = await repos.providerInvocations.listRecent();
    expect(recent.some((row) => row.needRef === need.id && row.succeeded)).toBe(true);
  });

  it("returns an honest, empty result for a Need or Requirement that does not exist, never throwing", async () => {
    const result = await formWork(deps(createNoProviderReasoningProvider()), "00000000-0000-4000-8000-000000000000", "00000000-0000-4000-8000-000000000001");
    expect(result.resolved).toBe(false);
  });
});
