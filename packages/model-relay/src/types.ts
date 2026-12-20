export type ModelMessageRole = "system" | "user" | "assistant";

export interface ModelMessage {
  role: ModelMessageRole;
  content: string;
}

export type JobState = "QUEUED" | "CLAIMED" | "RUNNING" | "COMPLETED" | "FAILED" | "EXPIRED";

export interface ModelJobSubmission {
  request_id: string;
  trace_id: string;
  capability: string;
  model: string;
  messages: readonly ModelMessage[];
  schema?: unknown;
  options?: Record<string, unknown>;
  temperature?: number;
  max_tokens?: number;
  ttl_ms: number;
}

export interface WorkerRuntime {
  engine?: string;
  accelerator?: string;
}

export interface WorkerHealthSnapshot {
  model_verified: boolean;
  served_models?: string[];
  last_heartbeat_at?: string;
  healthy: boolean;
}

export interface ModelResult {
  request_id: string;
  trace_id?: string;
  provider: string;
  model: string;
  requested_model?: string;
  finish_reason?: string;
  runtime?: WorkerRuntime;
  worker_health?: WorkerHealthSnapshot;
  worker_id: string;
  content: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  queue_ms: number;
  inference_ms: number;
  completed_at: string;
  error?: string;
}

export interface ModelJob {
  id: string;
  request_id: string;
  trace_id: string;
  capability: string;
  model: string;
  messages: readonly ModelMessage[];
  schema?: unknown;
  options?: Record<string, unknown>;
  temperature?: number;
  max_tokens?: number;
  state: JobState;
  created_at: string;
  expires_at: string;
  claimed_by?: string;
  claimed_at?: string;
  lease_expires_at?: string;
  result?: ModelResult;
}

export interface WorkerRecord {
  worker_id: string;
  model: string;
  capacity?: number;
  served_models?: string[];
  model_verified?: boolean;
  runtime?: WorkerRuntime;
  last_heartbeat_at: string;
}
