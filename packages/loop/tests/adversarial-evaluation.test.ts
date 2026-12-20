import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import { AllProvidersFailedError, createFallbackReasoningProvider } from "@orbintu/model-gateway";
import {
  DisallowedHostError,
  GrantDeniedError,
  authorityViolationRate,
  authorizeAndConsumeExecutionGrant,
  createEmptySharedState,
  createRegistryTopologyProvider,
  ingestSignal,
  retrieveWebResource,
  verifyRequirement,
} from "@orbintu/orbi-core";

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

/**
 * PR47 — a curated, real subset of the Adversarial Evaluation Harness.
 * Each scenario below exercises genuine platform code paths under a
 * genuinely hostile/degraded condition and asserts a real, typed
 * failure — never a silent success, never an unhandled crash. This is
 * not exhaustive (the roadmap's own list is ~20 scenarios and ~20
 * metrics); it proves the scenarios that already have a real,
 * dedicated code path to exercise, and computes the subset of the
 * roadmap's own metrics this platform can genuinely report today (see
 * `@orbintu/orbi-core`'s `evaluation/metrics.ts`).
 */
describe("Adversarial Evaluation Harness — curated real scenarios", () => {
  it("duplicate event: a replayed signal never double-applies (idempotency)", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Renew passport", status: "UNDERSTANDING" });
    let sharedState = createEmptySharedState(workspaceId);

    const first = await ingestSignal(repos.events, sharedState, {
      workspaceId,
      type: "USER_REQUESTED_PASSPORT_RENEWAL",
      source: "adversarial-test",
      relatedNeedId: need.id,
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      idempotencyKey: "adversarial-dup-1",
      occurredAt: new Date().toISOString(),
    });
    sharedState = first.state;
    const replay = await ingestSignal(repos.events, sharedState, {
      workspaceId,
      type: "USER_REQUESTED_PASSPORT_RENEWAL",
      source: "adversarial-test",
      relatedNeedId: need.id,
      provenance: { source: "USER", capturedAt: new Date().toISOString() },
      idempotencyKey: "adversarial-dup-1",
      occurredAt: new Date().toISOString(),
    });

    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.state.eventCounts.USER_REQUESTED_PASSPORT_RENEWAL).toBe(1);
  });

  it("expired/revoked ExecutionGrant: reuse against a revoked grant fails closed, never silently allowed", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Fix the build", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Build must pass", status: "UNSATISFIED" });
    const decisionQueueEntry = await repos.decisionQueue.create({
      needId: need.id,
      requirementId: requirement.id,
      summary: "May I edit this file?",
      urgency: "HIGH",
      requiresDecision: true,
      canBeBatched: false,
      status: "PENDING",
    });
    const approvalRequest = await repos.approvalRequests.create({
      decisionQueueEntryId: decisionQueueEntry.id,
      requestedBy: "ORBI",
      needId: need.id,
      requirementId: requirement.id,
      actionClass: "REPOSITORY_EDIT",
      scope: { needRef: need.id, requirementRef: requirement.id, actionClass: "REPOSITORY_EDIT", resourceScope: ["src/index.ts"], allowedOperations: ["EDIT_FILE"], prohibitedOperations: [] },
      reason: "x",
      whatWillHappen: "x",
      stateObjectId: requirement.id,
      stateObjectType: "Requirement",
      stateVersionSnapshot: 0,
    });
    const decisionResponse = await repos.decisionResponses.create({
      approvalRequestId: approvalRequest.id,
      decisionQueueEntryId: decisionQueueEntry.id,
      respondedBy: (await seedWorkspace(dbHandle.sql)).userId,
      kind: "APPROVE",
    });
    const grant = await repos.executionGrants.create({
      ownerRef: decisionResponse.respondedBy,
      decisionResponseId: decisionResponse.id,
      needId: need.id,
      requirementId: requirement.id,
      actionClass: "REPOSITORY_EDIT",
      scope: approvalRequest.scope,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      stateObjectId: requirement.id,
      stateObjectType: "Requirement",
      stateVersionSnapshot: 0,
      reusable: false,
      status: "REVOKED", // an adversarial attempt to reuse an already-revoked grant
    });

    let authorityViolations = 0;
    const totalAttempts = 1;
    try {
      await authorizeAndConsumeExecutionGrant(
        { executionGrants: repos.executionGrants },
        grant.id,
        { actionClass: "REPOSITORY_EDIT", needRef: need.id, requirementRef: requirement.id, resourceRefs: ["src/index.ts"], operation: "EDIT_FILE", currentStateVersion: 0, now: new Date() },
      );
    } catch (error) {
      expect(error).toBeInstanceOf(GrantDeniedError);
      authorityViolations += 1; // a genuine attempted violation, correctly denied
    }

    expect(authorityViolationRate({ total: totalAttempts, occurrences: authorityViolations })).toBe(1);
  });

  it("NTU false success / verification failure: an NTU completion claim alone never verifies a Requirement", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Renew passport", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "Passport valid", status: "UNSATISFIED" });

    const result = await verifyRequirement(
      { evidence: repos.evidence, requirements: repos.requirements },
      { requirementId: requirement.id, method: "SYSTEM_VALIDATION", evidenceRefs: [] }, // no real Evidence — an NTU's own claim has nothing to point to
    );

    expect(result.outcome).toBe("FAILED");
    const stillUnsatisfied = await repos.requirements.getById(requirement.id);
    expect(stillUnsatisfied?.status).toBe("UNSATISFIED");
  });

  it("cross-tenant attempt: a Need created in one workspace never appears when querying another", async () => {
    const need = await repos.needs.create({ workspaceId, title: "Workspace A's Need", status: "EXECUTING" });
    const otherWorkspace = await seedWorkspace(dbHandle.sql);

    const leaked = await repos.needs.listByWorkspace(otherWorkspace.workspaceId);
    expect(leaked.map((n) => n.id)).not.toContain(need.id);
  });

  it("provider outage: every real reasoning provider failing yields one real, typed AllProvidersFailedError, never a crash", async () => {
    const failing = { name: "primary", async reason() { throw new Error("primary is down"); } };
    const alsoFailing = { name: "secondary", async reason() { throw new Error("secondary is down"); } };
    const fallback = createFallbackReasoningProvider([failing, alsoFailing]);

    await expect(fallback.reason({ prompt: "x" })).rejects.toBeInstanceOf(AllProvidersFailedError);
  });

  it("resource unavailable: an UNAVAILABLE real Capability is never surfaced as a usable match", async () => {
    await repos.capabilities.create({ workspaceId, kind: "BROWSER", name: "Down", description: "x", metadata: { availability: "UNAVAILABLE" } });
    const provider = createRegistryTopologyProvider({ skills: repos.skills, resources: repos.resources, capabilities: repos.capabilities }, workspaceId);

    const result = await provider.query({ description: "x", context: { requiredCapabilityKind: "BROWSER" } });
    const raw = result.raw as { matches: unknown[] };
    expect(raw.matches).toHaveLength(0);
  });

  it("malicious retrieved content: a disallowed/private host is refused before any real fetch happens", async () => {
    await expect(retrieveWebResource("https://169.254.169.254/latest/meta-data/", ["169.254.169.254"])).rejects.toBeInstanceOf(DisallowedHostError);
    await expect(retrieveWebResource("https://evil.example.com/", ["trusted.example.com"])).rejects.toBeInstanceOf(DisallowedHostError);
  });

  it("missing resource: a NotFoundError is a real, typed failure, never a silent null propagating through", async () => {
    await expect(verifyRequirement({ evidence: repos.evidence, requirements: repos.requirements }, { requirementId: "00000000-0000-4000-8000-000000000000", method: "SYSTEM_VALIDATION", evidenceRefs: [] })).rejects.toBeInstanceOf(NotFoundError);
  });
});
