import { describe, expect, it, vi } from "vitest";
import { AnthropicApiError, createAnthropicReasoningProvider } from "../src/providers/anthropic.js";

/**
 * Every test here uses a fake `fetchImpl` — none of them make a real
 * network call or spend real money. This adapter is not exercised
 * against the live Anthropic API anywhere in this repository.
 */
function fakeFetch(response: { ok: boolean; status?: number; json?: unknown; text?: string }) {
  return vi.fn(async () => ({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.json,
    text: async () => response.text ?? "",
  })) as unknown as typeof fetch;
}

describe("createAnthropicReasoningProvider", () => {
  it("is named ANTHROPIC", () => {
    const provider = createAnthropicReasoningProvider({ apiKey: "test-key", fetchImpl: fakeFetch({ ok: true }) });
    expect(provider.name).toBe("ANTHROPIC");
  });

  it("sends the expected request shape and headers", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: { content: [{ type: "text", text: "hi" }] } });
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      model: "claude-test-model",
      fetchImpl: fetchSpy,
    });

    await provider.reason({ prompt: "What should I do?" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers["x-api-key"]).toBe("test-key");
    expect(init.headers["anthropic-version"]).toBeDefined();
    const body = JSON.parse(init.body);
    expect(body.model).toBe("claude-test-model");
    expect(body.messages).toEqual([{ role: "user", content: "What should I do?" }]);
  });

  it("extracts the text content block from a successful response", async () => {
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      fetchImpl: fakeFetch({ ok: true, json: { content: [{ type: "text", text: "Renew the passport first." }] } }),
    });

    const result = await provider.reason({ prompt: "anything" });
    expect(result.content).toBe("Renew the passport first.");
    expect(result.raw).toBeDefined();
  });

  it("throws AnthropicApiError on a non-ok response, without fabricating a result", async () => {
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      fetchImpl: fakeFetch({ ok: false, status: 401, text: "invalid api key" }),
    });

    await expect(provider.reason({ prompt: "anything" })).rejects.toBeInstanceOf(AnthropicApiError);
  });

  it("LIP-02 — parses real, provider-reported usage into ReasoningUsage", async () => {
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      fetchImpl: fakeFetch({ ok: true, json: { model: "claude-haiku-4-5", content: [{ type: "text", text: "pong" }], usage: { input_tokens: 12, output_tokens: 3 } } }),
    });

    const result = await provider.reason({ prompt: "ping" });
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
  });

  it("LIP-02 — computes a real costEstimate only for a known, priced model", async () => {
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      fetchImpl: fakeFetch({ ok: true, json: { model: "claude-haiku-4-5", content: [{ type: "text", text: "pong" }], usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 } } }),
    });

    const result = await provider.reason({ prompt: "ping" });
    expect(result.costEstimate).toBeCloseTo(1 + 5, 5);
  });

  it("LIP-02 — never fabricates a costEstimate for an unpriced/unknown model (e.g. the retired default)", async () => {
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      fetchImpl: fakeFetch({ ok: true, json: { model: "claude-3-5-haiku-latest", content: [{ type: "text", text: "pong" }], usage: { input_tokens: 12, output_tokens: 3 } } }),
    });

    const result = await provider.reason({ prompt: "ping" });
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
    expect(result.costEstimate).toBeUndefined();
  });

  it("respects a custom baseUrl (for testing against a fake server, never the real API in this repo)", async () => {
    const fetchSpy = fakeFetch({ ok: true, json: { content: [{ type: "text", text: "ok" }] } });
    const provider = createAnthropicReasoningProvider({
      apiKey: "test-key",
      baseUrl: "http://localhost:9999",
      fetchImpl: fetchSpy,
    });

    await provider.reason({ prompt: "x" });
    const [url] = (fetchSpy as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe("http://localhost:9999/v1/messages");
  });
});
