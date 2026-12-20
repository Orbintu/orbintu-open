import { describe, expect, it } from "vitest";
import { buildIntelligenceQualityDashboard, formatIntelligenceQualityDashboard } from "../src/index.js";

describe("buildIntelligenceQualityDashboard", () => {
  it("marks every Live Quality row BLOCKED_NO_PROVIDER when no live provider is configured — the honest current state", () => {
    const rows = buildIntelligenceQualityDashboard({ liveProviderConfigured: false, liveRQualityProven: false });
    const liveRows = rows.filter((r) => r.dimension === "Live Quality" || r.dimension === "Live Intelligence" || r.dimension === "Live Proposals" || r.dimension === "Live Intelligence Score");
    expect(liveRows.length).toBeGreaterThan(0);
    expect(liveRows.every((r) => r.status === "BLOCKED_NO_PROVIDER")).toBe(true);
  });

  it("marks Provider Connectivity READY and Live Quality NOT_RUN once a live provider is configured but no live run has proven quality yet", () => {
    const rows = buildIntelligenceQualityDashboard({ liveProviderConfigured: true, liveRQualityProven: false });
    expect(rows.find((r) => r.subsystem === "R" && r.dimension === "Provider Connectivity")?.status).toBe("READY");
    expect(rows.find((r) => r.subsystem === "R" && r.dimension === "Live Quality")?.status).toBe("NOT_RUN");
  });

  it("marks every Live Quality dimension PROVEN only once liveRQualityProven is genuinely true", () => {
    const rows = buildIntelligenceQualityDashboard({ liveProviderConfigured: true, liveRQualityProven: true });
    expect(rows.find((r) => r.subsystem === "R" && r.dimension === "Live Quality")?.status).toBe("PROVEN");
    expect(rows.find((r) => r.subsystem === "Learning" && r.dimension === "Repeated Real Learning")?.status).toBe("PROVEN");
  });

  it("never collapses distinct dimensions into one status — architecture/control rows stay PROVEN regardless of live state", () => {
    const disabled = buildIntelligenceQualityDashboard({ liveProviderConfigured: false, liveRQualityProven: false });
    const enabled = buildIntelligenceQualityDashboard({ liveProviderConfigured: true, liveRQualityProven: true });
    expect(disabled.find((r) => r.dimension === "Contract")?.status).toBe("PROVEN");
    expect(enabled.find((r) => r.dimension === "Contract")?.status).toBe("PROVEN");
    expect(disabled.find((r) => r.dimension === "Control")?.status).toBe("PROVEN");
  });

  it("keeps B's Real Topology at its own honest PARTIAL status, independent of live state", () => {
    const rows = buildIntelligenceQualityDashboard({ liveProviderConfigured: true, liveRQualityProven: true });
    expect(rows.find((r) => r.subsystem === "B" && r.dimension === "Real Topology")?.status).toBe("PARTIAL");
  });
});

describe("formatIntelligenceQualityDashboard", () => {
  it("renders every row's subsystem, dimension, and status as readable text", () => {
    const rows = buildIntelligenceQualityDashboard({ liveProviderConfigured: false, liveRQualityProven: false });
    const text = formatIntelligenceQualityDashboard(rows);
    expect(text).toContain("R Contract");
    expect(text).toContain("PROVEN");
    expect(text).toContain("BLOCKED_NO_PROVIDER");
  });
});
