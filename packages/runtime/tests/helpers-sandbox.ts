import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Repositories } from "@orbintu/db";
import type { ReasoningProvider } from "@orbintu/model-gateway";
import { REAL3_FIXTURE_PATH, REAL3_REQUIRED_CONTENT, delegateCapability, materializeAuthorizedResources, real3Sources, runPortfolioCycle, type ExecutionEnvironmentProvider, type NtuExecutionDeps, type Real3Sources, type RegisteredCommand } from "../src/index.js";

/** Shared scaffolding for sandbox-execution tests: a temp source repository, the scripted R, and cycle/executor dependency builders bound to ONE provider. */
export const tmpDir = (l: string) => mkdtempSync(path.join(os.tmpdir(), `sbh-${l}-`));
export const TARGET = REAL3_FIXTURE_PATH;
export const RC = "The sandbox proof marker holds the required value";
export const WRITE_OK = `require('fs').writeFileSync(${JSON.stringify(TARGET)}, ${JSON.stringify(REAL3_REQUIRED_CONTENT)})`;

export function makeSourceRepo(): string {
  const src = tmpDir("src");
  const git = (...a: string[]) => execFileSync("git", a, { cwd: src, stdio: "pipe" });
  git("init", "-q"); git("config", "user.email", "t@example.test"); git("config", "user.name", "t");
  mkdirSync(path.join(src, "docs/reality/fixtures"), { recursive: true }); writeFileSync(path.join(src, TARGET), "REAL3_MARKER=UNSET\n"); writeFileSync(path.join(src, "README.md"), "readme\n");
  git("add", "-A"); git("commit", "-q", "-m", "base");
  return src;
}

export const PROC = (js: string, extra: Partial<RegisteredCommand> = {}): Partial<RegisteredCommand> => ({ fileEdit: undefined, file: process.execPath, args: ["-e", js], allowedPaths: [TARGET], ...extra });

export const scriptedR = (): ReasoningProvider => ({ name: "stub-r", async reason(req) {
  const target = /^- Requirement \([A-Z_]+\): (.+)$/m.exec(req.prompt)?.[1];
  return { content: JSON.stringify({ kind: "UNDERSTANDING", summary: "s", requirementProposals: target ? [] : [{ kind: "REQUIREMENT_PROPOSAL", description: RC }], demandProposals: target ? [
    { kind: "DEMAND_PROPOSAL", demandType: "EXECUTION", description: "Apply the registered marker update inside the isolated repository" },
    { kind: "DEMAND_PROPOSAL", demandType: "VERIFICATION", description: "Verify the sandbox proof marker holds the required value" }] : [] }) };
} });

export interface Harness {
  sources: () => Real3Sources;
  sandboxCfg: () => { config: { sourceRoot: string; parent: string }; provider: ExecutionEnvironmentProvider; cleanupOnVerified?: boolean };
  formed: (over?: Partial<RegisteredCommand>, opts?: { approval?: boolean; projectId?: string }) => Promise<{ need: { id: string; workspaceId: string }; req: { id: string }; capsule: { id: string; workNodeId: string | null } }>;
  tick: (executeWork?: boolean) => Promise<unknown>;
  xdeps: (over?: Partial<NtuExecutionDeps> & { avail?: Real3Sources }) => NtuExecutionDeps;
}

export function makeHarness(ctx: { repos: Repositories; workspaceId: () => string; userId: () => string; projectId: () => string; src: string; parent: () => string; provider: () => ExecutionEnvironmentProvider }): Harness {
  let sources: Real3Sources = real3Sources(ctx.src);
  const { repos } = ctx;
  const sandboxCfg = () => ({ config: { sourceRoot: ctx.src, parent: ctx.parent() }, provider: ctx.provider() });
  const cycle = (executeWork: boolean) => runPortfolioCycle({
    needs: repos.needs, goals: repos.goals, projects: repos.projects, decisionQueue: repos.decisionQueue, requirements: repos.requirements, evidence: repos.evidence, work: repos.work, taskCapsules: repos.taskCapsules, ntuRuns: repos.ntuRuns, openLoops: repos.openLoops,
    skills: repos.skills, resources: repos.resources, capabilities: repos.capabilities, responsibilities: repos.responsibilities, waitConditions: repos.waitConditions, policyRules: repos.policyRules, learningCandidates: repos.learningCandidates,
    reasoningProvider: scriptedR(), approvalRequests: repos.approvalRequests, decisionResponses: repos.decisionResponses, executionGrants: repos.executionGrants,
    orchestration: { events: repos.events, hypotheses: repos.hypotheses, executeWork, sandbox: sandboxCfg() }, truthSources: { available: sources.available, entries: sources.entries },
  }, ctx.workspaceId());
  return {
    sources: () => sources, sandboxCfg,
    tick: (executeWork = true) => cycle(executeWork),
    async formed(over = {}, opts = {}) {
      sources = real3Sources(ctx.src, over);
      const pid = opts.projectId ?? ctx.projectId();
      await materializeAuthorizedResources({ resources: repos.resources }, ctx.workspaceId(), pid, { repository: sources.available.repository, file: sources.available.file });
      await delegateCapability(repos, ctx.workspaceId(), "Registered marker update");
      if (opts.approval) await repos.policyRules.create({ workspaceId: ctx.workspaceId(), sourceLevel: "HARD_POLICY", category: "IRREVERSIBLE_ACTION", appliesTo: "MACHINE_EXECUTE:EXECUTION", effect: "REQUIRE_APPROVAL", reason: "r", changedBy: ctx.userId(), changeReason: "t" });
      const need = await repos.needs.create({ workspaceId: ctx.workspaceId(), projectId: pid, title: "Update the sandbox proof marker", currentReality: "Unset.", desiredReality: "Set.", status: "UNDERSTANDING" } as never);
      const req = await repos.requirements.create({ needId: need.id, description: RC, status: "UNSATISFIED" });
      await cycle(false);
      const capsule = (await repos.taskCapsules.listByRequirement(req.id)).find((c) => (c.compiledContract as { capabilityRequirements?: Array<{ ref?: string }> } | null)?.capabilityRequirements?.some((r) => r.ref === "command:set-real3-marker"))!;
      return { need, req, capsule };
    },
    xdeps(over = {}) {
      const x = repos; const s = over.avail ?? sources;
      const orch = { events: x.events, hypotheses: x.hypotheses, coverage: { skills: x.skills, resources: x.resources, capabilities: x.capabilities, policyRules: x.policyRules, work: x.work }, evidence: x.evidence, truth: { available: { ...s.available, sandboxFile: {} }, entries: s.entries }, taskSignals: async () => [] as string[] };
      const justified = { orch, readinessDeps: { learningCandidates: x.learningCandidates, waitConditions: x.waitConditions }, needs: x.needs, requirements: x.requirements, evidence: x.evidence, work: x.work, taskCapsules: x.taskCapsules, decisionQueue: x.decisionQueue, approvals: { approvalRequests: x.approvalRequests, executionGrants: x.executionGrants, decisionQueue: x.decisionQueue } } as never;
      const { avail: _a, ...rest } = over; void _a;
      return { justified, workspaceId: ctx.workspaceId(), needs: x.needs, requirements: x.requirements, evidence: x.evidence, taskCapsules: x.taskCapsules, work: x.work, ntuRuns: x.ntuRuns, sandbox: sandboxCfg(), ...rest } as NtuExecutionDeps;
    },
  };
}
