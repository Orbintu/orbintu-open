import type { ReasoningProvider, ReasoningRequest, ReasoningResult, ReasoningUsage } from "../reasoning.js";

/**
 * REAL-5A: a LOCAL, self-hosted semantic supplier behind the SAME ReasoningProvider interface.
 * Contract: an OpenAI-compatible chat-completions endpoint (llama.cpp server, Ollama /v1, LM Studio, mlx-lm server, ...).
 * No credential is required or sent. It is NOT a general HTTP client: the endpoint must be loopback, and redirects are refused.
 * Every test uses a fake `fetchImpl`; this repository never downloads a model or starts a server.
 */
export const LOCAL_PROVIDER_NAME = "LOCAL_SELF_HOSTED";

export class LocalEndpointRefusedError extends Error {
  constructor(reason: string) {
    super(`Local model endpoint refused: ${reason}`);
    this.name = "LocalEndpointRefusedError";
  }
}

export class LocalModelApiError extends Error {
  constructor(public readonly status: number, public readonly body: string) {
    super(`Local model request failed (${status})`);
    this.name = "LocalModelApiError";
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Safe URL parsing; returns the normalized base (no trailing slash) and its credential-free identity. */
export function parseLoopbackBaseUrl(raw: string): { baseUrl: string; identity: string } {
  if (typeof raw !== "string" || raw.trim() === "") throw new LocalEndpointRefusedError("no endpoint configured");
  if (/[\s`$;|&<>\\]/.test(raw)) throw new LocalEndpointRefusedError("endpoint contains characters that are not part of a plain URL");
  let url: URL;
  try { url = new URL(raw); } catch { throw new LocalEndpointRefusedError("not a valid URL"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new LocalEndpointRefusedError(`scheme "${url.protocol.replace(":", "")}" is not allowed`);
  if (url.username || url.password) throw new LocalEndpointRefusedError("embedded credentials are not allowed");
  if (url.search || url.hash) throw new LocalEndpointRefusedError("query strings and fragments are not allowed");
  if (!LOOPBACK_HOSTS.has(url.hostname)) throw new LocalEndpointRefusedError("only a loopback address (localhost, 127.0.0.1, ::1) is allowed");
  const path = url.pathname.replace(/\/+$/, "");
  return { baseUrl: `${url.protocol}//${url.host}${path}`, identity: url.host };
}

export interface LocalProviderConfig {
  baseUrl: string;
  model: string;
  fetchImpl?: typeof fetch;
  maxTokens?: number;
  /** Ask the server for JSON mode (`response_format`). Off by default: not every local server supports it. */
  jsonMode?: boolean;
  /** SOV-0B: constrain generation to the request's JSON Schema (`response_format: json_schema`) when the caller supplies one. Off by default; the reply is validated either way. */
  schemaMode?: boolean;
  contextWindow?: number;
}

interface ChatCompletionsResponse {
  id?: string;
  model?: string;
  choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export function createLocalReasoningProvider(config: LocalProviderConfig): ReasoningProvider {
  const { baseUrl, identity } = parseLoopbackBaseUrl(config.baseUrl);
  if (!config.model || !config.model.trim()) throw new LocalEndpointRefusedError("LOCAL_MODEL_NAME is required");
  const model = config.model.trim();
  const fetchImpl = config.fetchImpl ?? fetch;
  const url = /\/v1$/.test(baseUrl) ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;

  return {
    name: LOCAL_PROVIDER_NAME,
    // BACKEND-04b: already running on this developer's own machine — zero marginal cost, not merely "no per-call API charge" (contrast REMOTE_WORKER's SELF_HOSTED, which has real infrastructure cost elsewhere).
    profile: { providerClass: "LOCAL_SELF_HOSTED", billingClass: "FREE_DEVELOPMENT", model, contextWindow: config.contextWindow, structuredOutput: config.schemaMode ? "SCHEMA_CONSTRAINED" : config.jsonMode ? "JSON_MODE" : "PROMPT_ONLY", toolSupport: "UNKNOWN", source: "OPERATOR_CONFIGURATION", endpoint: identity, baseUrl },

    async reason(request: ReasoningRequest): Promise<ReasoningResult> {
      const response = await fetchImpl(url, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: request.prompt }],
          temperature: 0,
          stream: false,
          max_tokens: config.maxTokens ?? 4096,
          ...(config.schemaMode && request.responseSchema ? { response_format: { type: "json_schema", json_schema: { name: request.responseSchema.name, strict: true, schema: request.responseSchema.schema } } } : config.jsonMode ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      if (!response.ok) throw new LocalModelApiError(response.status, await response.text().catch(() => ""));

      const data = (await response.json()) as ChatCompletionsResponse;
      const raw = data.choices?.[0]?.message?.content;
      const usage: ReasoningUsage | undefined = data.usage ? { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens } : undefined;
      // Local inference has no metered price: costEstimate stays undefined (never fabricated).
      return { content: typeof raw === "string" ? raw : "", usage, metadata: { model: data.model ?? model, requestId: data.id, finishReason: data.choices?.[0]?.finish_reason } };
    },
  };
}
