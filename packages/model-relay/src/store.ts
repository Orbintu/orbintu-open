import { randomUUID } from "node:crypto";
import type { ModelJob, ModelJobSubmission, WorkerHealthSnapshot, WorkerRecord, WorkerRuntime } from "./types.js";
import { IllegalJobTransitionError, JobNotFoundError, LeaseMismatchError, RequestIdentityMismatchError } from "./errors.js";

/** A worker counts as healthy at completion time if it heartbeated within this window (the reference worker heartbeats every 15 s). */
export const WORKER_HEALTHY_WITHIN_MS = 90_000;

export interface CreateJobResult {
  job: ModelJob;
  /** True only when this call actually created a new job — false when an identical `request_id` already existed and the existing job was returned untouched (the real idempotency guarantee: a retried submission never double-queues work). */
  created: boolean;
}

export interface ClaimResult {
  job: ModelJob;
}

/**
 * CLOUD-MODEL-POC-02 — the relay's real job state machine, in-memory
 * (a PoC broker: no persistence across restarts, deliberately — jobs
 * are short-lived, bounded by their own `ttl_ms`, and nothing about
 * ORBINTU's own canonical state depends on this store surviving a
 * restart). Every transition is atomic within one synchronous call —
 * JavaScript's own single-threaded event loop is the real concurrency
 * guarantee here, the same discipline this repository's in-process
 * reducers already rely on; two "simultaneous" claims from concurrent
 * HTTP requests still serialize through this one function, so exactly
 * one ever wins.
 *
 * `resolveEffectiveState` is applied on every read/mutation: a job
 * whose overall `expires_at` has passed is EXPIRED regardless of its
 * stored `state` (a job-level TTL, separate from a worker's lease); a
 * CLAIMED/RUNNING job whose `lease_expires_at` has passed but is still
 * within its own `expires_at` silently reverts to QUEUED — reclaimable
 * by a different worker (REAL: "worker death"/"lease expiry" never
 * needs a caller to know or care that time has passed; the very next
 * read/claim naturally observes the honest current state).
 */
export function createInMemoryJobStore() {
  const jobsById = new Map<string, ModelJob>();
  const jobIdByRequestId = new Map<string, string>();
  const workers = new Map<string, WorkerRecord>();

  /**
   * CLOUD-MODEL-02: "worker healthy + model verified" as the relay observed it when a result arrived — the completing worker
   * heartbeated recently AND its own last heartbeat said its loopback server really serves the job's model. Recorded into the
   * result as evidence; the relay itself never refuses on it (the caller decides what evidence it requires).
   */
  function healthOf(workerId: string, model: string, now: Date): WorkerHealthSnapshot {
    const w = workers.get(workerId);
    if (!w) return { model_verified: false, healthy: false };
    const fresh = now.getTime() - new Date(w.last_heartbeat_at).getTime() <= WORKER_HEALTHY_WITHIN_MS;
    const verified = w.model_verified === true && w.model === model && (w.served_models ?? []).includes(model);
    return { model_verified: verified, ...(w.served_models ? { served_models: w.served_models } : {}), last_heartbeat_at: w.last_heartbeat_at, healthy: fresh };
  }

  function resolveEffectiveState(job: ModelJob, now: Date): ModelJob {
    if (job.state === "COMPLETED" || job.state === "FAILED" || job.state === "EXPIRED") return job;
    if (new Date(job.expires_at).getTime() <= now.getTime()) {
      job.state = "EXPIRED";
      return job;
    }
    if ((job.state === "CLAIMED" || job.state === "RUNNING") && job.lease_expires_at && new Date(job.lease_expires_at).getTime() <= now.getTime()) {
      job.state = "QUEUED";
      job.claimed_by = undefined;
      job.claimed_at = undefined;
      job.lease_expires_at = undefined;
    }
    return job;
  }

  return {
    createJob(submission: ModelJobSubmission, now: Date): CreateJobResult {
      const existingId = jobIdByRequestId.get(submission.request_id);
      if (existingId) {
        const existing = jobsById.get(existingId);
        if (existing) return { job: resolveEffectiveState(existing, now), created: false };
      }
      const job: ModelJob = {
        id: randomUUID(),
        request_id: submission.request_id,
        trace_id: submission.trace_id,
        capability: submission.capability,
        model: submission.model,
        messages: submission.messages,
        schema: submission.schema,
        options: submission.options,
        temperature: submission.temperature,
        max_tokens: submission.max_tokens,
        state: "QUEUED",
        created_at: now.toISOString(),
        expires_at: new Date(now.getTime() + submission.ttl_ms).toISOString(),
      };
      jobsById.set(job.id, job);
      jobIdByRequestId.set(job.request_id, job.id);
      return { job, created: true };
    },

    getJob(jobId: string, now: Date): ModelJob {
      const job = jobsById.get(jobId);
      if (!job) throw new JobNotFoundError(jobId);
      return resolveEffectiveState(job, now);
    },

    /** The `POST /v1/model/jobs/claim` pull: the oldest job that is genuinely claimable right now (QUEUED, or a CLAIMED/RUNNING job whose lease already lapsed — `resolveEffectiveState` above already reverts that to QUEUED on sight), optionally restricted to a worker's own served `model`. Never hands out a job a lease still genuinely protects. */
    claimNext(input: { workerId: string; leaseMs: number; model?: string }, now: Date): ClaimResult | null {
      let candidate: ModelJob | undefined;
      for (const job of jobsById.values()) {
        resolveEffectiveState(job, now);
        if (job.state !== "QUEUED") continue;
        if (input.model && job.model !== input.model) continue;
        if (!candidate || new Date(job.created_at).getTime() < new Date(candidate.created_at).getTime()) candidate = job;
      }
      if (!candidate) return null;
      candidate.state = "CLAIMED";
      candidate.claimed_by = input.workerId;
      candidate.claimed_at = now.toISOString();
      candidate.lease_expires_at = new Date(now.getTime() + input.leaseMs).toISOString();
      return { job: candidate };
    },

    /** A worker signalling it has actually started inference (CLAIMED -> RUNNING) — same lease holder only. Optional for a worker that completes fast enough never to bother, so `complete`/`fail` also accept a CLAIMED job directly. */
    markRunning(jobId: string, workerId: string, now: Date): ModelJob {
      const job = jobsById.get(jobId);
      if (!job) throw new JobNotFoundError(jobId);
      resolveEffectiveState(job, now);
      if (job.state !== "CLAIMED") throw new IllegalJobTransitionError(jobId, job.state, "mark running");
      if (job.claimed_by !== workerId) throw new LeaseMismatchError(jobId, job.claimed_by, workerId);
      job.state = "RUNNING";
      return job;
    },

    /**
     * CLOUD-MODEL-02: `requestId`/`traceId`, when supplied (the HTTP route always supplies both), must match the job — a result for
     * another request or trajectory is refused before anything is recorded. `servedModel` is what the worker's upstream reported
     * serving; it is recorded as the result's `model` (the caller, not the relay, decides whether it is acceptable).
     */
    complete(jobId: string, input: { workerId: string; content: string; usage?: { inputTokens?: number; outputTokens?: number }; inferenceMs?: number; requestId?: string; traceId?: string; servedModel?: string; finishReason?: string; runtime?: WorkerRuntime }, now: Date): ModelJob {
      const job = jobsById.get(jobId);
      if (!job) throw new JobNotFoundError(jobId);
      resolveEffectiveState(job, now);
      if (job.state !== "CLAIMED" && job.state !== "RUNNING") throw new IllegalJobTransitionError(jobId, job.state, "complete");
      if (job.claimed_by !== input.workerId) throw new LeaseMismatchError(jobId, job.claimed_by, input.workerId);
      if (input.requestId !== undefined && input.requestId !== job.request_id) throw new RequestIdentityMismatchError(jobId, "request_id", job.request_id, input.requestId);
      if (input.traceId !== undefined && input.traceId !== job.trace_id) throw new RequestIdentityMismatchError(jobId, "trace_id", job.trace_id, input.traceId);
      const queueMs = job.claimed_at ? new Date(job.claimed_at).getTime() - new Date(job.created_at).getTime() : 0;
      const inferenceMs = input.inferenceMs ?? (job.claimed_at ? now.getTime() - new Date(job.claimed_at).getTime() : 0);
      job.state = "COMPLETED";
      job.result = {
        request_id: job.request_id,
        trace_id: job.trace_id,
        provider: "remote_worker",
        model: input.servedModel ?? job.model,
        requested_model: job.model,
        ...(input.finishReason ? { finish_reason: input.finishReason } : {}),
        ...(input.runtime ? { runtime: input.runtime } : {}),
        worker_health: healthOf(input.workerId, job.model, now),
        worker_id: input.workerId,
        content: input.content,
        usage: input.usage,
        queue_ms: queueMs,
        inference_ms: inferenceMs,
        completed_at: now.toISOString(),
      };
      return job;
    },

    fail(jobId: string, input: { workerId: string; error: string; requestId?: string }, now: Date): ModelJob {
      const job = jobsById.get(jobId);
      if (!job) throw new JobNotFoundError(jobId);
      resolveEffectiveState(job, now);
      if (job.state !== "CLAIMED" && job.state !== "RUNNING") throw new IllegalJobTransitionError(jobId, job.state, "fail");
      if (job.claimed_by !== input.workerId) throw new LeaseMismatchError(jobId, job.claimed_by, input.workerId);
      if (input.requestId !== undefined && input.requestId !== job.request_id) throw new RequestIdentityMismatchError(jobId, "request_id", job.request_id, input.requestId);
      job.state = "FAILED";
      job.result = {
        request_id: job.request_id,
        trace_id: job.trace_id,
        requested_model: job.model,
        worker_health: healthOf(input.workerId, job.model, now),
        provider: "remote_worker",
        model: job.model,
        worker_id: input.workerId,
        content: "",
        queue_ms: job.claimed_at ? new Date(job.claimed_at).getTime() - new Date(job.created_at).getTime() : 0,
        inference_ms: job.claimed_at ? now.getTime() - new Date(job.claimed_at).getTime() : 0,
        completed_at: now.toISOString(),
        error: input.error,
      };
      return job;
    },

    heartbeat(input: { workerId: string; model: string; capacity?: number; servedModels?: string[]; modelVerified?: boolean; runtime?: WorkerRuntime }, now: Date): WorkerRecord {
      const record: WorkerRecord = {
        worker_id: input.workerId, model: input.model, capacity: input.capacity,
        ...(input.servedModels ? { served_models: input.servedModels } : {}),
        ...(input.modelVerified !== undefined ? { model_verified: input.modelVerified } : {}),
        ...(input.runtime ? { runtime: input.runtime } : {}),
        last_heartbeat_at: now.toISOString(),
      };
      workers.set(input.workerId, record);
      return record;
    },

    /** Diagnostic only — never called by any real relay endpoint's own logic, used by tests and could back a future /v1/model/workers listing. */
    listWorkers(): readonly WorkerRecord[] {
      return [...workers.values()];
    },

    /** Diagnostic-only accessor for tests; no endpoint exposes the raw job list. */
    _jobCount(): number {
      return jobsById.size;
    },
  };
}

export type InMemoryJobStore = ReturnType<typeof createInMemoryJobStore>;
