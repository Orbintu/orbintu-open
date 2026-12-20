import type { FastifyInstance } from "fastify";
import { repos } from "../db.js";
import { requireResponsibilityInWorkspace } from "../ownership.js";

/**
 * PC-17 — Responsibilities made a real, dedicated product surface.
 * `docs/CORE_PRODUCT_BASELINE.md` found Responsibilities had no route
 * at all — only reachable as a read-only array embedded in
 * `GET /portfolio`.
 *
 * A real, structural limitation reported honestly rather than
 * papered over: `Need` has no `responsibilityRef`/`responsibilityId`
 * field anywhere in this platform — a Responsibility "produces Needs
 * over time" only as a design intent (`responsibility.ts`'s own doc
 * comment), never as a real, queryable link today. `Commitment` is
 * the one real entity that does link to a Responsibility
 * (`CommitmentRepository.listByResponsibility`, a real SQL-level
 * query) — deadlines/recurring obligations, not Needs, are what this
 * detail view can actually show for real.
 */
interface CreateResponsibilityBody {
  title: string;
  description?: string;
}

export async function responsibilityRoutes(app: FastifyInstance) {
  app.get("/responsibilities", async (request) => {
    const responsibilities = await repos.responsibilities.listByWorkspace(request.workspaceId!);
    return { responsibilities };
  });

  /**
   * LPR-01 — a real, observed gap: `ResponsibilityRepository.create`
   * was fully real (PC-17) but had no route at all, only ever reached
   * directly by tests/seed scripts. A person could see Responsibilities
   * but never create one from the real product. Same minimal,
   * no-questionnaire shape PC-06 already established for Goal/Project.
   */
  app.post<{ Body: CreateResponsibilityBody }>("/responsibilities", async (request, reply) => {
    if (!request.body?.title?.trim()) {
      reply.code(400);
      return { error: "title is required" };
    }
    const responsibility = await repos.responsibilities.create({
      workspaceId: request.workspaceId!,
      title: request.body.title.trim(),
      description: request.body.description?.trim() || null,
    });
    reply.code(201);
    return { responsibility };
  });

  app.get<{ Params: { id: string } }>("/responsibilities/:id", async (request, reply) => {
    const responsibility = await requireResponsibilityInWorkspace(request.params.id, request.workspaceId!);
    if (!responsibility) {
      reply.code(404);
      return { error: "Responsibility not found" };
    }

    const commitments = await repos.commitments.listByResponsibility(responsibility.id);
    return { responsibility, commitments };
  });
}
