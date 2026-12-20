import { describe, expect, it, vi } from "vitest";
import { createNvidiaNimReasoningProvider, NvidiaNimApiError } from "../src/providers/nvidia-nim.js";
import { createReasoningProviderFromEnv } from "../src/from-env.js";
import { createLiveReasoningProvider } from "../src/live.js";
import { classifyProviderFailure } from "../src/failure.js";
import { semanticSupplierOf } from "../src/supplier.js";
import { withReasoningTimeout, ReasoningTimeoutError } from "../src/timeout.js";

/**
 * BACKEND-04 — every test here uses a fake `fetchImpl`, exactly like
 * `anthropic.test.ts`/`local.test.ts`: none of them make a real
 * network call or spend real money. This adapter is not exercised
 * against the live NVIDIA API anywhere in this repository — that live
 * proof is a separate, explicit, credentialed step (see
 * docs/LAUNCH_READINESS.md's REAL MODEL row).
 */
function fakeFetch(response: { ok: boolean; status?: number; json?: unknown; text?: string }) {
  return vi.fn(async () => ({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.json,
    text: async () => response.text ?? "",
  })) as unknown as typeof fetch;
}
const ok = { id: "chatcmpl-nim-1", model: "meta/llama-3.1-70b-instruct", choices: [{ message: { content: '{"understood":true}' }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 12 } };

describe("createNvidiaNimReasoningProvider", () => {
  it("is named NVIDIA_NIM with CLOUD_API provenance, never a price fabricated", async () => {
    const provider = createNvidiaNimReasoningProvider({ apiKey: "test-key", model: "meta/llama-3.1-70b-instruct", fetchImpl: fakeFetch({ ok: true, json: ok }) });
    expect(provider.name).toBe("NVIDIA_NIM");
    expect(provider.profile).toMatchObject({ providerClass: "CLOUD_API", billingClass: "UNKNOWN", model: "meta/llama-3.1-70b-instruct", structuredOutput: "PROMPT_ONLY", source: "OPERATOR_CONFIGURATION" });
    const result = await provider.reason({ prompt: "What should ORBI do?" });
    expect(result.content).toBe('{"understood":true}');
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 12 });
    expect(result.costEstimate).toBeUndefined();
  });

  it("BACKEND-04b: billingClass defaults to UNKNOWN — never inferred as free — but is honored exactly when the operator explicitly sets it", () => {
    const noBillingClass = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fakeFetch({ ok: true, json: ok }) });
    expect(noBillingClass.profile?.billingClass).toBe("UNKNOWN");

    const explicit = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", billingClass: "FREE_DEVELOPMENT", fetchImpl: fakeFetch({ ok: true, json: ok }) });
    expect(explicit.profile?.billingClass).toBe("FREE_DEVELOPMENT");
  });

  it("sends the expected OpenAI-compatible request shape and a Bearer auth header, never the key in a query string or body", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: ok });
    const provider = createNvidiaNimReasoningProvider({ apiKey: "sk-nim-secret", model: "meta/llama-3.1-70b-instruct", fetchImpl: fetchSpy });

    await provider.reason({ prompt: "hello" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]! as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(init.headers.authorization).toBe("Bearer sk-nim-secret");
    expect(url).not.toContain("sk-nim-secret");
    const body = JSON.parse(init.body as string);
    expect(body).not.toHaveProperty("apiKey");
    expect(JSON.stringify(body)).not.toContain("sk-nim-secret");
    expect(body.model).toBe("meta/llama-3.1-70b-instruct");
    expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
  });

  it("requests schema-constrained generation only when schemaMode is on and the caller supplied a responseSchema", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: ok });
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fetchSpy, schemaMode: true });
    await provider.reason({ prompt: "x", responseSchema: { name: "Understanding", schema: { type: "object" } } });
    const body = JSON.parse((fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]![1].body);
    expect(body.response_format).toEqual({ type: "json_schema", json_schema: { name: "Understanding", strict: true, schema: { type: "object" } } });
    expect(provider.profile?.structuredOutput).toBe("SCHEMA_CONSTRAINED");
  });

  it("never sends response_format when schemaMode is off, even with a responseSchema supplied", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: ok });
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fetchSpy });
    await provider.reason({ prompt: "x", responseSchema: { name: "Understanding", schema: { type: "object" } } });
    const body = JSON.parse((fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]![1].body);
    expect(body.response_format).toBeUndefined();
  });

  it("throws NvidiaNimApiError on a non-ok response, without fabricating a result — 401/429/503 all classify correctly", async () => {
    for (const status of [401, 429, 503]) {
      const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fakeFetch({ ok: false, status, text: "provider error" }) });
      const error = await provider.reason({ prompt: "x" }).catch((e) => e);
      expect(error).toBeInstanceOf(NvidiaNimApiError);
      const expectedKind = status === 401 ? "AUTH" : status === 429 ? "RATE_LIMIT" : "SERVER";
      expect(classifyProviderFailure(error)).toBe(expectedKind);
    }
  });

  it("a malformed (non-string) message content never fabricates text — returns empty content, not a thrown error or invented text", async () => {
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fakeFetch({ ok: true, json: { id: "x", model: "m", choices: [{ message: {} }] } }) });
    const result = await provider.reason({ prompt: "x" });
    expect(result.content).toBe("");
  });

  it("throws constructor errors for a missing API key or missing model, before any network call", () => {
    expect(() => createNvidiaNimReasoningProvider({ apiKey: "", model: "m" })).toThrow(/API key/);
    expect(() => createNvidiaNimReasoningProvider({ apiKey: "k", model: "" })).toThrow(/model/);
  });

  it("respects a custom baseUrl (for testing against a fake server, never the real API in this repo)", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: ok });
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", baseUrl: "http://localhost:9999/v1", fetchImpl: fetchSpy });
    await provider.reason({ prompt: "x" });
    expect((fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe("http://localhost:9999/v1/chat/completions");
  });

  it("a hanging call is bounded by the generic ReasoningProvider timeout wrapper, the same safety net every live provider gets", async () => {
    const neverResolves: typeof fetch = () => new Promise(() => {});
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: neverResolves });
    const bounded = withReasoningTimeout(provider, 20);
    await expect(bounded.reason({ prompt: "x" })).rejects.toBeInstanceOf(ReasoningTimeoutError);
  });

  it("is CONNECTED_CLOUD on the founder-facing semantic-supplier surface, same status class as ANTHROPIC — never a fabricated distinct status", () => {
    const provider = createNvidiaNimReasoningProvider({ apiKey: "k", model: "m", fetchImpl: fakeFetch({ ok: true, json: ok }) });
    expect(semanticSupplierOf(provider).status).toBe("CONNECTED_CLOUD");
  });

  describe("createReasoningProviderFromEnv / createLiveReasoningProvider wiring", () => {
    it("MODEL_PROVIDER=NVIDIA_NIM with a real key and MODEL_NAME builds the real adapter", () => {
      const provider = createReasoningProviderFromEnv({ env: { MODEL_PROVIDER: "NVIDIA_NIM", MODEL_API_KEY: "k", MODEL_NAME: "meta/llama-3.1-70b-instruct" } });
      expect(provider.name).toBe("NVIDIA_NIM");
    });

    it("MODEL_PROVIDER=NVIDIA_NIM without MODEL_NAME throws — never silently picks a default model id", () => {
      expect(() => createReasoningProviderFromEnv({ env: { MODEL_PROVIDER: "NVIDIA_NIM", MODEL_API_KEY: "k" } })).toThrow(/MODEL_NAME/);
    });

    it("MODEL_PROVIDER=NVIDIA_NIM without a key falls back to the honest no-provider default, never a live adapter with no credential", () => {
      const provider = createReasoningProviderFromEnv({ env: { MODEL_PROVIDER: "NVIDIA_NIM", MODEL_NAME: "m" } });
      expect(provider.name).not.toBe("NVIDIA_NIM");
    });

    it("createLiveReasoningProvider requires a real spending ceiling for NVIDIA_NIM — same as ANTHROPIC, unlike LOCAL/REMOTE_WORKER — never unlimited real spend", () => {
      const withoutBudget = createLiveReasoningProvider({ env: { MODEL_PROVIDER: "NVIDIA_NIM", MODEL_API_KEY: "k", MODEL_NAME: "m" } });
      expect(withoutBudget.name).not.toBe("NVIDIA_NIM");

      const withBudget = createLiveReasoningProvider({ env: { MODEL_PROVIDER: "NVIDIA_NIM", MODEL_API_KEY: "k", MODEL_NAME: "m", MODEL_MAX_COST_PER_WINDOW: "5" } });
      expect(withBudget.name).toBe("NVIDIA_NIM");
    });
  });
});
