import { describe, expect, it } from "vitest";
import { allocateWorkOwner } from "../src/index.js";

describe("allocateWorkOwner", () => {
  it("never delegates AUTHORITY to a machine, even with real MACHINE coverage found", () => {
    expect(allocateWorkOwner({ demandType: "AUTHORITY", coverageSourceKind: "MACHINE" })).toBe("USER");
  });

  it("never delegates AUTHORITY to a machine when no coverage was found at all", () => {
    expect(allocateWorkOwner({ demandType: "AUTHORITY" })).toBe("USER");
  });

  it("allocates to USER when B found real HUMAN-sourced coverage", () => {
    expect(allocateWorkOwner({ demandType: "EXECUTION", coverageSourceKind: "HUMAN" })).toBe("USER");
  });

  it("allocates to NTU when B found real MACHINE/SKILL/SYSTEM-sourced coverage", () => {
    for (const coverageSourceKind of ["MACHINE", "SKILL", "SYSTEM"] as const) {
      expect(allocateWorkOwner({ demandType: "EXECUTION", coverageSourceKind })).toBe("NTU");
    }
  });

  it("allocates to SHARED when B found only ambiguous RESOURCE-sourced coverage", () => {
    expect(allocateWorkOwner({ demandType: "EXECUTION", coverageSourceKind: "RESOURCE" })).toBe("SHARED");
  });

  it("defaults an uncovered JUDGMENT demand to USER — human cognition is not assumed away", () => {
    expect(allocateWorkOwner({ demandType: "JUDGMENT" })).toBe("USER");
  });

  it("defaults an uncovered INFORMATION/KNOWLEDGE demand to NTU — a cheap retrieval attempt first", () => {
    expect(allocateWorkOwner({ demandType: "INFORMATION" })).toBe("NTU");
    expect(allocateWorkOwner({ demandType: "KNOWLEDGE" })).toBe("NTU");
  });

  it("defaults an uncovered EXECUTION/VERIFICATION demand to SHARED — genuinely unclear who should act", () => {
    expect(allocateWorkOwner({ demandType: "EXECUTION" })).toBe("SHARED");
    expect(allocateWorkOwner({ demandType: "VERIFICATION" })).toBe("SHARED");
  });

  it("is a pure, deterministic function — the same input always yields the same output", () => {
    const input = { demandType: "JUDGMENT" as const, coverageSourceKind: "SKILL" as const };
    expect(allocateWorkOwner(input)).toBe(allocateWorkOwner(input));
  });
});
