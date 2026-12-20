import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    hookTimeout: 30_000,
    testTimeout: 30_000,
    globalSetup: "./tests/global-setup.ts",
    // Test files share one real Postgres database and each truncates all
    // tables in afterEach — parallel file execution would let one file's
    // truncate race another file's inserts.
    fileParallelism: false,
  },
});
