import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { retrieveFile, PathOutsideAuthorizedRootError } from "../src/index.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "orbintu-i-retrieval-"));
  await writeFile(path.join(root, "README.md"), "Setup instructions here\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("retrieveFile", () => {
  it("reads a real file within the authorized root", async () => {
    const result = await retrieveFile(root, "README.md");
    expect(result.exists).toBe(true);
    expect(result.content).toContain("Setup instructions");
  });

  it("reports exists: false for a missing file", async () => {
    const result = await retrieveFile(root, "missing.txt");
    expect(result.exists).toBe(false);
  });

  it("refuses a direct '..' traversal outside the authorized root", async () => {
    await expect(retrieveFile(root, "../etc/passwd")).rejects.toBeInstanceOf(PathOutsideAuthorizedRootError);
  });

  it("refuses an absolute path outside the authorized root", async () => {
    await expect(retrieveFile(root, "/etc/passwd")).rejects.toBeInstanceOf(PathOutsideAuthorizedRootError);
  });
});
