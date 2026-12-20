import { describe, expect, it } from "vitest";
import { ResourceDeclarationSchema } from "../src/index.js";

describe("ResourceDeclarationSchema", () => {
  it("parses a valid declaration for each kind", () => {
    for (const kind of ["HUMAN", "SYSTEM", "TOOL", "OTHER"] as const) {
      const valid = { kind, name: "x", description: "y" };
      expect(ResourceDeclarationSchema.parse(valid)).toEqual(valid);
    }
  });

  it("rejects an invalid kind", () => {
    expect(() => ResourceDeclarationSchema.parse({ kind: "ALIEN", name: "x", description: "y" })).toThrow();
  });

  it("rejects an empty name", () => {
    expect(() => ResourceDeclarationSchema.parse({ kind: "TOOL", name: "", description: "y" })).toThrow();
  });

  it("rejects an unknown extra field (.strict())", () => {
    expect(() =>
      ResourceDeclarationSchema.parse({ kind: "TOOL", name: "x", description: "y", extra: true }),
    ).toThrow();
  });
});
