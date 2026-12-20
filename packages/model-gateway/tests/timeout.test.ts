import { describe, expect, it } from "vitest";
import { ReasoningTimeoutError, withReasoningTimeout } from "../src/index.js";
import type { ReasoningProvider } from "../src/index.js";

function delayedProvider(name: string, delayMs: number, content = "done"): ReasoningProvider {
  return {
    name,
    async reason() {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { content };
    },
  };
}

describe("withReasoningTimeout", () => {
  it("returns the real result when the provider responds before the timeout", async () => {
    const provider = withReasoningTimeout(delayedProvider("fast", 5), 200);
    const result = await provider.reason({ prompt: "x" });
    expect(result.content).toBe("done");
  });

  it("throws ReasoningTimeoutError when the provider does not respond in time", async () => {
    const provider = withReasoningTimeout(delayedProvider("slow", 200), 20);
    await expect(provider.reason({ prompt: "x" })).rejects.toThrow(ReasoningTimeoutError);
  });

  it("propagates a real provider error unchanged when it fails before timing out", async () => {
    const failing: ReasoningProvider = {
      name: "failing",
      async reason() {
        throw new Error("real failure");
      },
    };
    const provider = withReasoningTimeout(failing, 200);
    await expect(provider.reason({ prompt: "x" })).rejects.toThrow("real failure");
  });
});
