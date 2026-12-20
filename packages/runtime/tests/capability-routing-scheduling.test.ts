import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import {
  createCatalogRoutedReasoningProvider,
  modelProfileFromProvider,
  NoEligibleModelError,
  NoInferenceCapacityError,
  type ModelCatalogEntry,
  type ModelProfile,
  type ModelSelectionPolicy,
  type ReasoningProvider,
} from "@orbintu/model-gateway";
import { handlePersonalRuntimeEvent } from "../src/index.js";
import { inferenceSchedulerLimitsFromEnv, scheduleReasoningProvider } from "../src/inference-scheduler.js";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";

/**
 * BACKEND-04 (thin A+B) — the catalog router behind the REAL, Postgres-backed InferenceScheduler:
 * select → admit the SELECTED provider/model under the caller's own tenant attribution → call.
 */
let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});
afterAll(async () => {
  await dbHandle.sql.end();
});
beforeEach(async () => {
  ({ userId, workspaceId } = await seedWorkspace(dbHandle.sql));
});
afterEach(async () => {
  await resetDatabase(dbHandle.sql);
});

const POLICY: ModelSelectionPolicy = { billing: { spendMode: "ZERO_SPEND" }, defaultSensitivity: "PRIVATE" };

function freeModel(modelId: string, content: string, overrides: Partial<ModelProfile> = {}): ModelCatalogEntry & { reasonSpy: ReturnType<typeof vi.fn> } {
  const reasonSpy = vi.fn(async () => ({ content }));
  const provider: ReasoningProvider = {
    name: "FREE_HOSTED",
    profile: { providerClass: "CLOUD_API", billingClass: "FREE_DEVELOPMENT", model: modelId, structuredOutput: "PROMPT_ONLY", toolSupport: "UNKNOWN", source: "OPERATOR_CONFIGURATION" },
    reason: reasonSpy,
  };
  return { provider, profile: { ...modelProfileFromProvider(provider), maxSensitivity: "PRIVATE", ...overrides }, reasonSpy };
}

describe("capability routing through the real InferenceScheduler", () => {
  it("the SELECTED model is admitted, with tenant attribution from the caller's own context (never from the router)", async () => {
    const weaker = freeModel("model-a", "a", { quality: 0.5 });
    const stronger = freeModel("model-b", "b", { quality: 0.9 });
    const scheduled = scheduleReasoningProvider(createCatalogRoutedReasoningProvider([weaker, stronger], POLICY), repos.inferenceAdmissions, {
      operationId: `routing:${workspaceId}`,
      workspaceId,
      userId,
      provider: "CATALOG_ROUTER",
      model: null,
      leaseMs: 30_000,
      limits: { maxActivePerModel: 1 },
    });

    const result = await scheduled.reason({ prompt: "x" });
    expect(result.content).toBe("b");
    expect(result.metadata?.routing).toMatchObject({ provider: "FREE_HOSTED", modelId: "model-b" });
    expect(weaker.reasonSpy).not.toHaveBeenCalled();

    const [row] = await dbHandle.sql`SELECT provider, model, workspace_id, user_id, status FROM inference_admissions WHERE operation_id = ${`routing:${workspaceId}`}`;
    expect(row).toMatchObject({ provider: "FREE_HOSTED", model: "model-b", workspace_id: workspaceId, user_id: userId, status: "RELEASED" });
  });

  it("per-model capacity is charged to the model that would actually serve — a full model is refused before any call", async () => {
    await repos.inferenceAdmissions.tryAdmit({ operationId: "occupying-op", workspaceId, userId, provider: "FREE_HOSTED", model: "model-b", leaseMs: 30_000, limits: {} });
    const only = freeModel("model-b", "b");
    const scheduled = scheduleReasoningProvider(createCatalogRoutedReasoningProvider([only], POLICY), repos.inferenceAdmissions, {
      operationId: `routing:${workspaceId}`,
      workspaceId,
      userId,
      provider: "CATALOG_ROUTER",
      leaseMs: 30_000,
      limits: { maxActivePerModel: 1 },
    });
    await expect(scheduled.reason({ prompt: "x" })).rejects.toBeInstanceOf(NoInferenceCapacityError);
    expect(only.reasonSpy).not.toHaveBeenCalled();
  });

  it("no eligible model: refused before any admission row is written", async () => {
    const only = freeModel("model-b", "b", { maxSensitivity: "NON_SENSITIVE" });
    const scheduled = scheduleReasoningProvider(createCatalogRoutedReasoningProvider([only], POLICY), repos.inferenceAdmissions, {
      operationId: `routing:${workspaceId}`,
      workspaceId,
      userId,
      provider: "CATALOG_ROUTER",
      limits: { maxActivePerWorkspace: 5 },
    });
    await expect(scheduled.reason({ prompt: "x" })).rejects.toBeInstanceOf(NoEligibleModelError);
    const rows = await dbHandle.sql`SELECT 1 FROM inference_admissions WHERE workspace_id = ${workspaceId}`;
    expect(rows).toHaveLength(0);
  });

  it("BACKEND-04e fallback: the second model is admitted on its own after the first attempt's admission is released (same operation id, real Postgres)", async () => {
    const primary = freeModel("model-a", "a", { quality: 0.9 });
    primary.reasonSpy.mockImplementation(async () => { throw Object.assign(new Error("rate limited"), { status: 429 }); });
    const secondary = freeModel("model-b", "b", { quality: 0.5 });
    const operationId = `fallback:${workspaceId}`;
    const scheduled = scheduleReasoningProvider(createCatalogRoutedReasoningProvider([primary, secondary], POLICY), repos.inferenceAdmissions, {
      operationId,
      workspaceId,
      userId,
      provider: "CATALOG_ROUTER",
      leaseMs: 30_000,
      limits: { maxActivePerModel: 1, maxActivePerWorkspace: 1 },
    });

    const result = await scheduled.reason({ prompt: "x" });
    expect(result.content).toBe("b");
    expect(result.metadata?.routing).toMatchObject({ modelId: "model-b", fallbackFrom: [{ modelId: "model-a", failure: "RATE_LIMIT" }] });
    // one admission row per operation id (upserted per attempt), ending on the model that actually served, released
    const [row] = await dbHandle.sql`SELECT provider, model, workspace_id, user_id, status FROM inference_admissions WHERE operation_id = ${operationId}`;
    expect(row).toMatchObject({ provider: "FREE_HOSTED", model: "model-b", workspace_id: workspaceId, user_id: userId, status: "RELEASED" });
  });

  it("Signal resolution (PersonalRuntimeService) is admitted by the scheduler too, attributed to the Signal's workspace and the caller-resolved user", async () => {
    const proposal = JSON.stringify({ kind: "SIGNAL_RESOLUTION_PROPOSAL", category: "NEED", rationale: "a real goal", confidence: 0.9, alternativeCategories: [] });
    const model = freeModel("model-b", proposal);
    const result = await handlePersonalRuntimeEvent(
      {
        events: repos.events,
        needs: repos.needs,
        reasoningProvider: createCatalogRoutedReasoningProvider([model], POLICY),
        scheduler: { admissions: repos.inferenceAdmissions, userId, limits: { maxActivePerWorkspace: 1 } },
      },
      { workspaceId, userId, type: "USER_MESSAGE", source: "test", idempotencyKey: randomUUID(), rawSignalText: "Prepare the release so five people can test it" },
    );
    expect(result.state).toBe("WAITING");
    expect(model.reasonSpy).toHaveBeenCalled();
    const [row] = await dbHandle.sql`SELECT provider, model, workspace_id, user_id, status FROM inference_admissions WHERE operation_id = ${`signal-resolution:${result.eventId}`}`;
    expect(row).toMatchObject({ provider: "FREE_HOSTED", model: "model-b", workspace_id: workspaceId, user_id: userId, status: "RELEASED" });
  });

  it("Signal resolution with the workspace at capacity stays saved and recoverable — never processed without admission", async () => {
    await repos.inferenceAdmissions.tryAdmit({ operationId: "occupying-op", workspaceId, userId, provider: "FREE_HOSTED", model: "model-b", leaseMs: 30_000, limits: {} });
    const model = freeModel("model-b", "{}");
    const result = await handlePersonalRuntimeEvent(
      {
        events: repos.events,
        needs: repos.needs,
        reasoningProvider: createCatalogRoutedReasoningProvider([model], POLICY),
        scheduler: { admissions: repos.inferenceAdmissions, userId, limits: { maxActivePerWorkspace: 1 } },
      },
      { workspaceId, userId, type: "USER_MESSAGE", source: "test", idempotencyKey: randomUUID(), rawSignalText: "Prepare the release" },
    );
    expect(result.state).toBe("FAILED_RECOVERABLY");
    expect(model.reasonSpy).not.toHaveBeenCalled();
    expect((await repos.events.getById(result.eventId))?.processedAt).toBeFalsy();
  });
});

describe("inferenceSchedulerLimitsFromEnv (shared by apps/api and apps/worker)", () => {
  it("is undefined — scheduler off, prior behavior — when no limit is set", () => {
    expect(inferenceSchedulerLimitsFromEnv({})).toBeUndefined();
  });
  it("activates with only the configured dimensions bounded", () => {
    expect(inferenceSchedulerLimitsFromEnv({ ORBINTU_INFERENCE_MAX_ACTIVE_PER_MODEL: "2", ORBINTU_INFERENCE_ADMISSION_LEASE_MS: "60000" })).toEqual({
      limits: { maxActivePerUser: undefined, maxActivePerWorkspace: undefined, maxActivePerProvider: undefined, maxActivePerModel: 2 },
      leaseMs: 60_000,
    });
  });
});
