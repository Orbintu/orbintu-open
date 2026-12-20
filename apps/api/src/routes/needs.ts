import type { FastifyInstance } from "fastify";
import type { NeedStatus } from "@orbintu/domain";
import { repos } from "../db.js";
import { requireNeedInWorkspace } from "../ownership.js";

/**
 * UI buckets are a presentation grouping over the real NeedStatus
 * lifecycle (packages/orbi-core's need-runtime), not a new status of
 * their own — nothing here writes anything.
 */
const BUCKET_STATUSES: Record<string, NeedStatus[]> = {
  // Freshly captured Needs (POSSIBLE/UNDERSTANDING) land here too — they
  // need the user's attention to become understood, same as a Need
  // explicitly waiting on the user.
  "needs-you": ["POSSIBLE", "UNDERSTANDING", "WAITING_USER"],
  working: ["EXECUTING", "READY_FOR_WORK"],
  waiting: ["WAITING_INFORMATION", "BLOCKED"],
};

export async function needRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { bucket?: string } }>("/needs", async (request) => {
    const allNeeds = await repos.needs.listByWorkspace(request.workspaceId!);

    const bucket = request.query.bucket;
    const statuses = bucket ? BUCKET_STATUSES[bucket] : undefined;
    const needs = statuses ? allNeeds.filter((need) => statuses.includes(need.status)) : allNeeds;

    return { needs };
  });

  app.get<{ Params: { id: string } }>("/needs/:id", async (request, reply) => {
    const need = await requireNeedInWorkspace(request.params.id, request.workspaceId!);
    if (!need) {
      reply.code(404);
      return { error: "Need not found" };
    }

    const [requirements, needEvidence, taskCapsules] = await Promise.all([
      repos.requirements.listByNeed(need.id),
      repos.evidence.listBySubject("NEED", need.id),
      repos.taskCapsules.listByNeed(need.id),
    ]);

    const requirementsWithEvidence = await Promise.all(
      requirements.map(async (requirement) => ({
        ...requirement,
        evidence: await repos.evidence.listBySubject("REQUIREMENT", requirement.id),
        workNodes: await repos.work.listWorkNodesByRequirement(requirement.id),
      })),
    );

    // PC-12 — real Work/Execution visibility: each TaskCapsule's real
    // NTURun history (with real events), so a caller can show what
    // ORBINTU is actually doing/has done without exposing internal
    // agent complexity as a stack trace. Sorted by `startedAt` — no
    // reliable order is guaranteed by the repository itself.
    const taskCapsulesWithRuns = await Promise.all(
      taskCapsules.map(async (capsule) => {
        const runs = await repos.ntuRuns.listByTaskCapsule(capsule.id);
        const runsWithEvents = await Promise.all(
          runs
            .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
            .map(async (run) => {
              const events = await repos.ntuRuns.listEvents(run.id);
              return { ...run, events: events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()) };
            }),
        );
        return { ...capsule, runs: runsWithEvents };
      }),
    );

    return {
      need,
      needEvidence,
      requirements: requirementsWithEvidence,
      taskCapsules: taskCapsulesWithRuns,
    };
  });
}
