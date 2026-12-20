import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ExecutionGrantRow } from "@orbintu/db";
import { checkGrantValidity, type GrantUsageRequest } from "../src/index.js";

const NEED = randomUUID();
const REQUIREMENT = randomUUID();

function fakeGrant(overrides: Partial<ExecutionGrantRow> = {}): ExecutionGrantRow {
  const now = new Date();
  return {
    id: randomUUID(),
    ownerRef: randomUUID(),
    decisionResponseId: randomUUID(),
    needId: NEED,
    requirementId: REQUIREMENT,
    taskCapsuleId: null,
    actionClass: "REPOSITORY_EDIT",
    scope: {
      needRef: NEED,
      requirementRef: REQUIREMENT,
      actionClass: "REPOSITORY_EDIT",
      resourceScope: ["/repo/src/index.ts"],
      allowedOperations: ["EDIT_FILE"],
      prohibitedOperations: [],
    },
    issuedAt: now,
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    stateObjectId: REQUIREMENT,
    stateObjectType: "Requirement",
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
    requirementRef: REQUIREMENT,
    resourceRefs: ["/repo/src/index.ts"],
    operation: "EDIT_FILE",
    currentStateVersion: 0,
    now: new Date(),
    ...overrides,
  };
}

describe("checkGrantValidity — exact-scope approval", () => {
  it("allows a request that exactly matches the granted scope", () => {
    expect(checkGrantValidity(fakeGrant(), fakeRequest())).toEqual({ valid: true });
  });
});

describe("checkGrantValidity — scope mismatch", () => {
  it("denies a different actionClass", () => {
    const result = checkGrantValidity(fakeGrant(), fakeRequest({ actionClass: "REPOSITORY_WRITE" }));
    expect(result.valid).toBe(false);
  });

  it("denies a different Need", () => {
    const result = checkGrantValidity(fakeGrant(), fakeRequest({ needRef: randomUUID() }));
    expect(result.valid).toBe(false);
  });

  it("denies a different Requirement when the grant named one", () => {
    const result = checkGrantValidity(fakeGrant(), fakeRequest({ requirementRef: randomUUID() }));
    expect(result.valid).toBe(false);
  });

  it("denies a resource outside the granted resourceScope", () => {
    const result = checkGrantValidity(fakeGrant(), fakeRequest({ resourceRefs: ["/repo/src/other.ts"] }));
    expect(result.valid).toBe(false);
  });

  it("denies an operation not in allowedOperations", () => {
    const result = checkGrantValidity(fakeGrant(), fakeRequest({ operation: "DELETE_FILE" }));
    expect(result.valid).toBe(false);
  });

  it("denies an operation that is explicitly prohibited even if it would otherwise be allowed", () => {
    const grant = fakeGrant({ scope: { ...fakeGrant().scope, allowedOperations: ["EDIT_FILE", "DELETE_FILE"], prohibitedOperations: ["DELETE_FILE"] } });
    const result = checkGrantValidity(grant, fakeRequest({ operation: "DELETE_FILE" }));
    expect(result.valid).toBe(false);
  });
});

describe("checkGrantValidity — stale TaskCapsule / material state change", () => {
  it("denies when the current state version has moved past the grant's snapshot", () => {
    const result = checkGrantValidity(fakeGrant({ stateVersionSnapshot: 0 }), fakeRequest({ currentStateVersion: 1 }));
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/stale/i);
  });
});

describe("checkGrantValidity — expiry", () => {
  it("denies a grant whose expiresAt has already passed", () => {
    const grant = fakeGrant({ expiresAt: new Date(Date.now() - 1000) });
    const result = checkGrantValidity(grant, fakeRequest());
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/expired/i);
  });
});

describe("checkGrantValidity — revocation", () => {
  it("denies a REVOKED grant even before checking anything else", () => {
    const grant = fakeGrant({ status: "REVOKED", revokedAt: new Date() });
    const result = checkGrantValidity(grant, fakeRequest());
    expect(result.valid).toBe(false);
  });
});

describe("checkGrantValidity — repeated consumption", () => {
  it("denies a single-use grant that has already been consumed once", () => {
    const grant = fakeGrant({ reusable: false, usesConsumed: 1 });
    const result = checkGrantValidity(grant, fakeRequest());
    expect(result.valid).toBe(false);
  });

  it("denies a reusable, maxUses-bounded grant that has reached its limit", () => {
    const grant = fakeGrant({ reusable: true, maxUses: 3, usesConsumed: 3 });
    const result = checkGrantValidity(grant, fakeRequest());
    expect(result.valid).toBe(false);
  });

  it("allows a reusable, maxUses-bounded grant still under its limit", () => {
    const grant = fakeGrant({ reusable: true, maxUses: 3, usesConsumed: 2 });
    expect(checkGrantValidity(grant, fakeRequest())).toEqual({ valid: true });
  });

  it("allows an unbounded reusable grant regardless of prior uses", () => {
    const grant = fakeGrant({ reusable: true, maxUses: null, usesConsumed: 50 });
    expect(checkGrantValidity(grant, fakeRequest())).toEqual({ valid: true });
  });
});
