import { describe, expect, it, vi } from "vitest";
import {
  IllegalControlTransitionError,
  PolicyBlockedError,
  ReadinessBlockedError,
  selectNextAction,
  type ControlContext,
  type OControlPorts,
  type PolicyGate,
  type RBIProposal,
} from "../src/index.js";

function fakePort(proposal: RBIProposal) {
  return { run: vi.fn().mockResolvedValue(proposal) };
}

function fakePorts(): OControlPorts {
  return {
    r: fakePort({ summary: "R proposal" }),
    b: fakePort({ summary: "B proposal" }),
    i: fakePort({ summary: "I proposal" }),
  };
}

describe("selectNextAction", () => {
  it("selects RUN_R from NEW and invokes the R port with (state, context)", async () => {
    const ports = fakePorts();
    const context: ControlContext = { readinessSignals: {} };

    const decision = await selectNextAction(ports, {
      currentState: "NEW",
      requestedAction: "RUN_R",
      context,
    });

    expect(decision.action).toBe("RUN_R");
    expect(decision.nextState).toBe("RUN_R");
    expect(decision.proposal).toEqual({ summary: "R proposal" });
    expect(ports.r.run).toHaveBeenCalledWith("NEW", context);
    expect(ports.b.run).not.toHaveBeenCalled();
    expect(ports.i.run).not.toHaveBeenCalled();
  });

  it("selects RUN_B and RUN_I, invoking only the matching port", async () => {
    const ports = fakePorts();

    const bDecision = await selectNextAction(ports, {
      currentState: "RUN_R",
      requestedAction: "RUN_B",
      context: {},
    });
    expect(bDecision.proposal).toEqual({ summary: "B proposal" });
    expect(ports.r.run).not.toHaveBeenCalled();

    const iDecision = await selectNextAction(ports, {
      currentState: "RUN_R",
      requestedAction: "RUN_I",
      context: {},
    });
    expect(iDecision.proposal).toEqual({ summary: "I proposal" });
    expect(ports.b.run).toHaveBeenCalledTimes(1); // only from the previous call
  });

  it("selects ASK_USER and WAIT without invoking any port", async () => {
    const ports = fakePorts();

    const ask = await selectNextAction(ports, { currentState: "NEW", requestedAction: "ASK_USER", context: {} });
    expect(ask.proposal).toBeUndefined();

    const wait = await selectNextAction(ports, { currentState: "ASK_USER", requestedAction: "WAIT", context: {} });
    expect(wait.proposal).toBeUndefined();

    expect(ports.r.run).not.toHaveBeenCalled();
    expect(ports.b.run).not.toHaveBeenCalled();
    expect(ports.i.run).not.toHaveBeenCalled();
  });

  it("selects FORM_WORK when the readiness signal for it is present", async () => {
    const ports = fakePorts();
    const decision = await selectNextAction(ports, {
      currentState: "RUN_I",
      requestedAction: "FORM_WORK",
      context: { readinessSignals: { hasUnsatisfiedRequirement: true } },
    });
    expect(decision.action).toBe("FORM_WORK");
  });

  it("rejects FORM_WORK without an unsatisfied Requirement (No unsatisfied Requirement means no new Work)", async () => {
    const ports = fakePorts();
    await expect(
      selectNextAction(ports, {
        currentState: "RUN_I",
        requestedAction: "FORM_WORK",
        context: { readinessSignals: {} },
      }),
    ).rejects.toBeInstanceOf(ReadinessBlockedError);
  });

  it("selects VERIFY only with an evidence signal, rejects otherwise", async () => {
    const ports = fakePorts();

    const decision = await selectNextAction(ports, {
      currentState: "RUN_I",
      requestedAction: "VERIFY",
      context: { readinessSignals: { hasEvidence: true } },
    });
    expect(decision.action).toBe("VERIFY");

    await expect(
      selectNextAction(ports, {
        currentState: "RUN_I",
        requestedAction: "VERIFY",
        context: { readinessSignals: {} },
      }),
    ).rejects.toBeInstanceOf(ReadinessBlockedError);
  });

  it("selects COMPLETE only with a verified-requirement signal, rejects otherwise", async () => {
    const ports = fakePorts();

    const decision = await selectNextAction(ports, {
      currentState: "VERIFY",
      requestedAction: "COMPLETE",
      context: { readinessSignals: { requirementVerified: true } },
    });
    expect(decision.action).toBe("COMPLETE");

    await expect(
      selectNextAction(ports, {
        currentState: "VERIFY",
        requestedAction: "COMPLETE",
        context: { readinessSignals: {} },
      }),
    ).rejects.toBeInstanceOf(ReadinessBlockedError);
  });

  it("rejects a graph-illegal transition before any readiness/policy check runs", async () => {
    const ports = fakePorts();
    await expect(
      selectNextAction(ports, {
        currentState: "NEW",
        requestedAction: "COMPLETE",
        context: { readinessSignals: { requirementVerified: true } },
      }),
    ).rejects.toBeInstanceOf(IllegalControlTransitionError);
    expect(ports.r.run).not.toHaveBeenCalled();
  });

  it("a single policy veto blocks an otherwise-legal, readiness-satisfied action", async () => {
    const ports = fakePorts();
    const noAskUser: PolicyGate = (action) =>
      action === "ASK_USER" ? { allowed: false, reason: "user unavailable right now" } : true;

    await expect(
      selectNextAction(ports, {
        currentState: "NEW",
        requestedAction: "ASK_USER",
        context: {},
        policies: [noAskUser],
      }),
    ).rejects.toBeInstanceOf(PolicyBlockedError);
  });

  it("policy is checked after readiness, and does not override a failed readiness gate", async () => {
    const ports = fakePorts();
    const allowEverything: PolicyGate = () => true;

    await expect(
      selectNextAction(ports, {
        currentState: "RUN_I",
        requestedAction: "VERIFY",
        context: { readinessSignals: {} },
        policies: [allowEverything],
      }),
    ).rejects.toBeInstanceOf(ReadinessBlockedError);
  });
});
