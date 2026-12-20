import { describe, expect, it } from "vitest";
import { AGENT_DIAGNOSTIC_LABELS, LIVE_NEEDBENCH_V1, LOCAL_NEEDBENCH_REQUIRED_CATEGORIES, LOCAL_NEEDBENCH_V1, summarizeLocalBench } from "../src/index.js";

describe("LocalNeedBenchV1", () => {
  it("has ≥25 unique agent-authored cases covering every required category, and keeps LiveNeedBench V1 intact", () => {
    expect(LOCAL_NEEDBENCH_V1.length).toBeGreaterThanOrEqual(25);
    expect(new Set(LOCAL_NEEDBENCH_V1.map((c) => c.id)).size).toBe(LOCAL_NEEDBENCH_V1.length);
    const covered = new Set(LOCAL_NEEDBENCH_V1.map((c) => c.category));
    for (const c of LOCAL_NEEDBENCH_REQUIRED_CATEGORIES) expect(covered.has(c), c).toBe(true);
    expect(LOCAL_NEEDBENCH_V1.every((c) => c.labelStatus === "DRAFT_AGENT_LABEL")).toBe(true);
    expect(LOCAL_NEEDBENCH_V1.slice(0, LIVE_NEEDBENCH_V1.length)).toEqual([...LIVE_NEEDBENCH_V1]);
  });

  it("agent diagnostics can never be expressed as human review; with no runtime everything is NOT_ATTEMPTED", () => {
    expect(AGENT_DIAGNOSTIC_LABELS.some((l) => /HUMAN/.test(l))).toBe(false);
    const ids = LOCAL_NEEDBENCH_V1.map((c) => c.id);
    expect(summarizeLocalBench(ids, [])).toMatchObject({ provenance: "AGENT_DIAGNOSTIC", humanReviewed: false, attempted: 0, notAttempted: ids.length });
    const s = summarizeLocalBench(ids, [{ caseId: ids[0]!, label: "AGENT_DIAGNOSTIC_FAIL", failureClass: "STRUCTURED_OUTPUT", reviewerKind: "AGENT" }, { caseId: ids[1]!, label: "AGENT_DIAGNOSTIC_ACCEPT", reviewerKind: "AGENT" }]);
    expect(s).toMatchObject({ attempted: 2, accept: 1, fail: 1, failuresByClass: { STRUCTURED_OUTPUT: 1 } });
  });
});
