import { describe, expect, it } from "vitest";
import { SIGNAL_RESOLUTION_REQUESTED_OUTPUT_DESCRIPTION } from "../src/index.js";

describe("Signal classifier contract: EXPLORATION is defined narrowly", () => {
  const prompt = SIGNAL_RESOLUTION_REQUESTED_OUTPUT_DESCRIPTION.join(" ");

  it("EXPLORATION requires the person to say they are only curious / thinking aloud / have no intention", () => {
    expect(prompt).toMatch(/EXPLORATION is a Signal where the person themselves says they are only curious, thinking aloud, or have no plans or intention to make anything happen/);
  });

  it("a vague, large or unclear outcome is never EXPLORATION — a vague wish the person wants is still a GOAL or NEED", () => {
    expect(prompt).toMatch(/never chosen merely because the outcome is vague, large or unclear/);
    expect(prompt).toMatch(/still a GOAL or NEED/);
  });
});
