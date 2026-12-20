import type { FastifyInstance } from "fastify";
import { repos } from "../db.js";

/**
 * PC-24 — Core Product Telemetry. The real gap this closes:
 * `apps/worker`'s own portfolio cycle loop already computes a real
 * `PortfolioCycleResult` every tick (`packages/runtime`'s
 * `runPortfolioCycle`) and `apps/api`'s `POST /events` already returns
 * a real `RuntimeStepTrace[]` — but both were only ever `console.log`'d
 * or handed back to a caller nothing in this product actually calls.
 * There was no way for a person to see whether their own personal
 * runtime is doing anything at all.
 *
 * This route is deliberately not a new persisted telemetry table or
 * event log — every number below is computed live from data this
 * platform already persists, the same "prefer existing primitives"
 * discipline as every other PC milestone. No live model/provider call
 * is involved; this is pure structural counting.
 */
export async function telemetryRoutes(app: FastifyInstance) {
  app.get("/telemetry", async (request) => {
    const workspaceId = request.workspaceId!;

    const [needs, decisionsPending, openLoops, explorations, goals, projects, responsibilities, learningCandidates, events] = await Promise.all([
      repos.needs.listByWorkspace(workspaceId),
      repos.decisionQueue.listPending(workspaceId),
      repos.openLoops.listByWorkspace(workspaceId),
      repos.explorations.listByWorkspace(workspaceId),
      repos.goals.listByWorkspace(workspaceId),
      repos.projects.listByWorkspace(workspaceId),
      repos.responsibilities.listByWorkspace(workspaceId),
      repos.learningCandidates.listByWorkspace(workspaceId),
      repos.events.listByWorkspace(workspaceId),
    ]);

    const needsByStatus: Record<string, number> = {};
    for (const need of needs) {
      needsByStatus[need.status] = (needsByStatus[need.status] ?? 0) + 1;
    }

    const openLoopsByStatus: Record<string, number> = {};
    for (const loop of openLoops) {
      openLoopsByStatus[loop.status] = (openLoopsByStatus[loop.status] ?? 0) + 1;
    }

    const learningCandidatesByStatus: Record<string, number> = {};
    for (const candidate of learningCandidates) {
      learningCandidatesByStatus[candidate.status] = (learningCandidatesByStatus[candidate.status] ?? 0) + 1;
    }

    const explorationsOpen = explorations.filter((e) => e.status === "OPEN").length;

    const lastEvent = events.reduce<(typeof events)[number] | null>((latest, event) => {
      if (!latest || new Date(event.createdAt) > new Date(latest.createdAt)) return event;
      return latest;
    }, null);

    return {
      telemetry: {
        needsByStatus,
        needsTotal: needs.length,
        decisionsPending: decisionsPending.length,
        openLoopsByStatus,
        explorationsOpen,
        goalsTotal: goals.length,
        projectsTotal: projects.length,
        responsibilitiesTotal: responsibilities.length,
        learningCandidatesByStatus,
        eventsTotal: events.length,
        lastEventAt: lastEvent?.createdAt ?? null,
      },
    };
  });
}
