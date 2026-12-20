import type { ReasoningProvider, ReasoningResult } from "./reasoning.js";

/**
 * TEST ONLY. Deliberately published under the `@orbintu/model-gateway/testing`
 * subpath, not the package's main entry point, so it cannot be reached
 * by an accidental `import { createFakeReasoningProviderForTests } from
 * "@orbintu/model-gateway"` in production wiring. Returns a fixed,
 * deterministic result — it does no reasoning of any kind.
 */
export function createFakeReasoningProviderForTests(result: ReasoningResult): ReasoningProvider {
  return {
    name: "FAKE_TEST_PROVIDER",
    async reason() {
      return result;
    },
  };
}
