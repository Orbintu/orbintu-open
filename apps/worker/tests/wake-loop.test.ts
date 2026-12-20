import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWakeLoop } from "../src/wake-loop.js";

describe("startWakeLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("calls runWakeEngine (via listDue) on a fixed interval, and nothing before the first tick", async () => {
    const listDue = vi.fn().mockResolvedValue([]);
    const repos = { waitConditions: { listDue, resolve: vi.fn(), create: vi.fn() } };

    const handle = startWakeLoop(repos, 1000);
    expect(listDue).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(listDue).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    expect(listDue).toHaveBeenCalledTimes(3);

    handle.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(listDue).toHaveBeenCalledTimes(3);
  });

  it("a failed tick does not stop the loop", async () => {
    const listDue = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue([]);
    const repos = { waitConditions: { listDue, resolve: vi.fn(), create: vi.fn() } };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const handle = startWakeLoop(repos, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);

    expect(listDue).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalled();

    handle.stop();
    errorSpy.mockRestore();
  });
});
