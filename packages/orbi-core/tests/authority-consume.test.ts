import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError, type ExecutionGrantRow } from "@orbintu/db";
import { authorizeAndConsumeExecutionGrant, revokeExecutionGrant, GrantDeniedError, type GrantUsageRequest } from "../src/index.js";

const NEED = randomUUID();

function fakeGrant(overrides: Partial<ExecutionGrantRow> = {}): ExecutionGrantRow {
  const now = new Date();
  return {
    id: randomUUID(),
    ownerRef: randomUUID(),
    decisionResponseId: randomUUID(),
    needId: NEED,
    requirementId: null,
    taskCapsuleId: null,
    actionClass: "REPOSITORY_EDIT",
    scope: {
      needRef: NEED,
      actionClass: "REPOSITORY_EDIT",
      resourceScope: ["/repo/a.ts"],
      allowedOperations: ["EDIT_FILE"],
      prohibitedOperations: [],
    },
    issuedAt: now,
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    stateObjectId: NEED,
    stateObjectType: "Need",
    stateVersionSnapshot: 0,
    policyLineage: [],
    reusable: false,
    maxUses: null,
    usesConsumed: 0,
    status: "ACTIVE",
    revokedAt: null,
    stateVersion: 0,
    createdAt: now,
    ...overrides,
  } as ExecutionGrantRow;
}

function fakeRequest(overrides: Partial<GrantUsageRequest> = {}): GrantUsageRequest {
  return {
    actionClass: "REPOSITORY_EDIT",
    needRef: NEED,
    resourceRefs: ["/repo/a.ts"],
    operation: "EDIT_FILE",
    currentStateVersion: 0,
    now: new Date(),
    ...overrides,
  };
}

describe("authorizeAndConsumeExecutionGrant", () => {
  it("consumes a valid single-use grant and marks it CONSUMED", async () => {
    const grant = fakeGrant();
    const updateWithVersion = vi.fn().mockResolvedValue({ ...grant, usesConsumed: 1, status: "CONSUMED", stateVersion: 1 });
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion } };

    const result = await authorizeAndConsumeExecutionGrant(deps, grant.id, fakeRequest());

    expect(result.status).toBe("CONSUMED");
    expect(updateWithVersion).toHaveBeenCalledWith(grant.id, grant.stateVersion, { usesConsumed: 1, status: "CONSUMED" });
  });

  it("keeps a reusable, unexhausted grant ACTIVE after consumption", async () => {
    const grant = fakeGrant({ reusable: true, maxUses: 5, usesConsumed: 1 });
    const updateWithVersion = vi.fn().mockResolvedValue({ ...grant, usesConsumed: 2, stateVersion: 1 });
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion } };

    await authorizeAndConsumeExecutionGrant(deps, grant.id, fakeRequest());

    expect(updateWithVersion).toHaveBeenCalledWith(grant.id, grant.stateVersion, { usesConsumed: 2, status: "ACTIVE" });
  });

  it("throws GrantDeniedError and never calls updateWithVersion for an invalid grant", async () => {
    const grant = fakeGrant({ status: "REVOKED", revokedAt: new Date() });
    const updateWithVersion = vi.fn();
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion } };

    await expect(authorizeAndConsumeExecutionGrant(deps, grant.id, fakeRequest())).rejects.toThrow(GrantDeniedError);
    expect(updateWithVersion).not.toHaveBeenCalled();
  });

  it("throws GrantDeniedError on repeated consumption of an already-consumed single-use grant", async () => {
    const grant = fakeGrant({ reusable: false, usesConsumed: 1 });
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion: vi.fn() } };

    await expect(authorizeAndConsumeExecutionGrant(deps, grant.id, fakeRequest())).rejects.toThrow(GrantDeniedError);
  });

  it("throws NotFoundError for a grant id that does not exist", async () => {
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(null), updateWithVersion: vi.fn() } };
    await expect(authorizeAndConsumeExecutionGrant(deps, randomUUID(), fakeRequest())).rejects.toThrow(NotFoundError);
  });
});

describe("revokeExecutionGrant", () => {
  it("revokes an ACTIVE grant", async () => {
    const grant = fakeGrant();
    const updateWithVersion = vi.fn().mockResolvedValue({ ...grant, status: "REVOKED", revokedAt: new Date(), stateVersion: 1 });
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion } };

    const result = await revokeExecutionGrant(deps, grant.id);
    expect(result.status).toBe("REVOKED");
  });

  it("is a no-op success when the grant is already REVOKED", async () => {
    const grant = fakeGrant({ status: "REVOKED", revokedAt: new Date() });
    const updateWithVersion = vi.fn();
    const deps = { executionGrants: { getById: vi.fn().mockResolvedValue(grant), updateWithVersion } };

    const result = await revokeExecutionGrant(deps, grant.id);
    expect(result.status).toBe("REVOKED");
    expect(updateWithVersion).not.toHaveBeenCalled();
  });
});
