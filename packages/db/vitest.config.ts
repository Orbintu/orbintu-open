import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    hookTimeout: 30_000,
    testTimeout: 30_000,
    globalSetup: "./tests/global-setup.ts",
    // Test files share one real Postgres database and each truncates all
    // tables in afterEach — parallel file execution would let one file's
    // truncate race another file's inserts. Applied defensively now so
    // adding a second DB-backed test file later doesn't reintroduce the
    // flake (see packages/orbi-core, which hit exactly this).
    fileParallelism: false,
  },
});
