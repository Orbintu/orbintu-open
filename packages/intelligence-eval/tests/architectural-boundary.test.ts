import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const VENDOR_WORDS = ["anthropic", "openai", "gpt-", "claude-3", "claude-sonnet", "claude-opus", "gemini", "mistral", "cohere"];
const SRC_DIR = join(import.meta.dirname, "..", "src");

function collectTsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return collectTsFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

describe("architectural boundary — this package names capabilities, never a provider or model", () => {
  it("contains no provider/model vendor vocabulary anywhere in src/", () => {
    for (const file of collectTsFiles(SRC_DIR)) {
      const content = readFileSync(file, "utf8").toLowerCase();
      for (const word of VENDOR_WORDS) {
        expect(content, `${file} should not mention vendor vocabulary "${word}"`).not.toContain(word);
      }
    }
  });
});
