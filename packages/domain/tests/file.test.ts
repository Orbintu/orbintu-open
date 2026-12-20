import { describe, expect, it } from "vitest";
import { FileSchema } from "../src/index.js";

function validFile(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    name: "lease-agreement.pdf",
    location: "/documents/lease-agreement.pdf",
    sensitivity: "STANDARD",
    availability: "AVAILABLE",
    freshness: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("FileSchema", () => {
  it("parses a valid, minimal File", () => {
    expect(() => FileSchema.parse(validFile())).not.toThrow();
  });

  it("parses a File with real relations, provenance, and permission metadata", () => {
    const parsed = FileSchema.parse(
      validFile({
        mimeType: "application/pdf",
        sizeBytes: 204800,
        resourceRef: "33333333-3333-4333-8333-333333333333",
        ownerRef: "Alex",
        projectRef: "44444444-4444-4444-8444-444444444444",
        fieldRef: "housing",
        provenanceSource: "USER",
        permission: "read-only",
      }),
    );
    expect(parsed.mimeType).toBe("application/pdf");
    expect(parsed.permission).toBe("read-only");
  });

  it("rejects an empty name", () => {
    expect(() => FileSchema.parse(validFile({ name: "" }))).toThrow();
  });

  it("rejects an empty location", () => {
    expect(() => FileSchema.parse(validFile({ location: "" }))).toThrow();
  });

  it("rejects an unknown sensitivity", () => {
    expect(() => FileSchema.parse(validFile({ sensitivity: "TOP_SECRET" }))).toThrow();
  });

  it(".strict() rejects an unknown extra field — no content field exists to smuggle in", () => {
    expect(() => FileSchema.parse(validFile({ content: "file bytes here" }))).toThrow();
  });
});
