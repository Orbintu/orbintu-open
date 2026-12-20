import type { FastifyInstance } from "fastify";
import { NotFoundError } from "@orbintu/db";
import { repos } from "../db.js";
import { requireExplorationInWorkspace } from "../ownership.js";

interface CreateExplorationBody {
  topic: string;
  questions?: string[];
}

interface PromoteBody {
  title?: string;
}

/**
 * PC-18 — Minimum Viable Exploration. `docs/CORE_PRODUCT_BASELINE.md`'s
 * own finding: `EXPLORATION` is a real `SignalCategory` value with no
 * target entity to reconcile into — a Signal classified this way
 * honestly falls through to `DEFERRED`, never fabricated into a Need.
 * This is the real, minimal, standalone surface PC-18 asks for —
 * "preserve Exploration is not yet a Need" holds structurally: the
 * only way an Exploration ever becomes a Goal/Need is one of the two
 * explicit promotion routes below, never automatically, and never
 * through the Signal-resolution pipeline this route deliberately does
 * not touch.
 */
export async function explorationRoutes(app: FastifyInstance) {
  app.get("/explorations", async (request) => {
    const explorations = await repos.explorations.listByWorkspace(request.workspaceId!);
    return { explorations };
  });

  app.post<{ Body: CreateExplorationBody }>("/explorations", async (request, reply) => {
    if (!request.body.topic?.trim()) {
      reply.code(400);
      return { error: "topic is required" };
    }
    const exploration = await repos.explorations.create({
      workspaceId: request.workspaceId!,
      topic: request.body.topic.trim(),
      questions: request.body.questions,
    });
    reply.code(201);
    return { exploration };
  });

  // "Turn into Goal" — a real, explicit promotion. Reuses the real
  // Goal-creation mechanism (PC-06) unmodified; the Exploration itself
  // is archived (never deleted) with a real, traceable link to the
  // Goal it became.
  app.post<{ Params: { id: string }; Body: PromoteBody }>("/explorations/:id/promote-to-goal", async (request, reply) => {
    const exploration = await requireExplorationInWorkspace(request.params.id, request.workspaceId!);
    if (!exploration) {
      reply.code(404);
      return { error: "Exploration not found" };
    }
    if (exploration.status !== "OPEN") {
      reply.code(409);
      return { error: `Exploration is already ${exploration.status}` };
    }
    const goal = await repos.goals.create({ workspaceId: request.workspaceId!, title: request.body.title?.trim() || exploration.topic });
    const archived = await repos.explorations.archive(exploration.id, { promotedToGoalId: goal.id });
    return { exploration: archived, goal };
  });

  // "Create Need" — a real, explicit promotion, same discipline as
  // "Turn into Goal." Creates a real Need directly (the same real
  // quick-capture shortcut `POST /signals` already establishes for
  // unambiguous user intent — this is exactly that: a person has just
  // explicitly decided this Exploration should become real work).
  app.post<{ Params: { id: string }; Body: PromoteBody }>("/explorations/:id/create-need", async (request, reply) => {
    const exploration = await requireExplorationInWorkspace(request.params.id, request.workspaceId!);
    if (!exploration) {
      reply.code(404);
      return { error: "Exploration not found" };
    }
    if (exploration.status !== "OPEN") {
      reply.code(409);
      return { error: `Exploration is already ${exploration.status}` };
    }
    const need = await repos.needs.create({ workspaceId: request.workspaceId!, title: request.body.title?.trim() || exploration.topic, status: "POSSIBLE" });
    const archived = await repos.explorations.archive(exploration.id, { promotedToNeedId: need.id });
    return { exploration: archived, need };
  });

  app.post<{ Params: { id: string } }>("/explorations/:id/archive", async (request, reply) => {
    const exploration = await requireExplorationInWorkspace(request.params.id, request.workspaceId!);
    if (!exploration) {
      reply.code(404);
      return { error: "Exploration not found" };
    }
    try {
      const archived = await repos.explorations.archive(exploration.id);
      return { exploration: archived };
    } catch (error) {
      if (error instanceof NotFoundError) {
        reply.code(404);
        return { error: error.message };
      }
      throw error;
    }
  });
}
