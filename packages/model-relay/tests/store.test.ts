import { describe, expect, it } from "vitest";
import {
  createInMemoryJobStore,
  IllegalJobTransitionError,
  LeaseMismatchError,
  RequestIdentityMismatchError,
} from "../src/index.js";

const submission = {
  request_id: "request-1",
  trace_id: "trace-1",
  capability: "reasoning",
  model: "example/model",
  messages: [{ role: "user" as const, content: "hello" }],
  ttl_ms: 60_000,
};

describe("createInMemoryJobStore", () => {
  it("returns the same job for an idempotent submission", () => {
    const store = createInMemoryJobStore();
    const now = new Date("2026-01-01T00:00:00Z");
    const first = store.createJob(submission, now);
    const retry = store.createJob(submission, now);

    expect(first.created).toBe(true);
    expect(retry.created).toBe(false);
    expect(retry.job.id).toBe(first.job.id);
  });

  it("leases and completes a job with provenance", () => {
    const store = createInMemoryJobStore();
    const now = new Date("2026-01-01T00:00:00Z");
    const { job } = store.createJob(submission, now);

    store.heartbeat({
      workerId: "worker-1",
      model: "example/model",
      servedModels: ["example/model"],
      modelVerified: true,
    }, now);

    const claimed = store.claimNext({ workerId: "worker-1", leaseMs: 30_000 }, now);
    expect(claimed?.job.id).toBe(job.id);

    const completed = store.complete(job.id, {
      workerId: "worker-1",
      content: "world",
      requestId: "request-1",
      traceId: "trace-1",
      servedModel: "example/model",
      usage: { inputTokens: 4, outputTokens: 2 },
    }, new Date("2026-01-01T00:00:10Z"));

    expect(completed.state).toBe("COMPLETED");
    expect(completed.result?.content).toBe("world");
    expect(completed.result?.worker_health?.healthy).toBe(true);
  });

  it("reclaims an expired lease", () => {
    const store = createInMemoryJobStore();
    const now = new Date("2026-01-01T00:00:00Z");
    const { job } = store.createJob(submission, now);

    store.claimNext({ workerId: "worker-1", leaseMs: 1_000 }, now);
    const reclaimed = store.claimNext(
      { workerId: "worker-2", leaseMs: 30_000 },
      new Date("2026-01-01T00:00:02Z"),
    );

    expect(reclaimed?.job.id).toBe(job.id);
    expect(reclaimed?.job.claimed_by).toBe("worker-2");
  });

  it("rejects stale leases and mismatched identities", () => {
    const store = createInMemoryJobStore();
    const now = new Date("2026-01-01T00:00:00Z");
    const { job } = store.createJob(submission, now);
    store.claimNext({ workerId: "worker-1", leaseMs: 30_000 }, now);

    expect(() => store.complete(job.id, {
      workerId: "worker-2",
      content: "wrong",
    }, now)).toThrow(LeaseMismatchError);

    expect(() => store.complete(job.id, {
      workerId: "worker-1",
      content: "wrong",
      requestId: "another-request",
    }, now)).toThrow(RequestIdentityMismatchError);
  });

  it("rejects invalid state transitions", () => {
    const store = createInMemoryJobStore();
    const now = new Date("2026-01-01T00:00:00Z");
    const { job } = store.createJob(submission, now);

    expect(() => store.markRunning(job.id, "worker-1", now)).toThrow(IllegalJobTransitionError);
  });
});
