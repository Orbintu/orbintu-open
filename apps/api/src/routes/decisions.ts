import type { FastifyInstance } from "fastify";
import type { AuthorityScope, DecisionResponseKind } from "@orbintu/domain";
import { ConcurrencyConflictError, NotFoundError } from "@orbintu/db";
import { resolveDecisionResponse } from "@orbintu/orbi-core";
import { repos } from "../db.js";
import { requireApprovalRequestInWorkspace, requireDecisionQueueEntryInWorkspace } from "../ownership.js";

interface RespondBody {
  approvalRequestId: string;
  kind: DecisionResponseKind;
  narrowedScope?: AuthorityScope;
  rationale?: string;
}

/**
 * The real "Needs You" surface: every real, still-`PENDING`/`BATCHED`
 * `DecisionQueueEntry`, joined with its `ApprovalRequest` when one
 * exists — so a viewer sees exactly what the roadmap requires ("what is
 * needed, why, exact action, exact scope, consequences"), never a vague
 * "Allow ORBINTU?". `POST /decisions/respond` is the real human-response
 * entry point: it creates a real `DecisionResponse` row and then drives
 * the exact same `resolveDecisionResponse` (`@orbintu/orbi-core`'s
 * `authority/`) every other caller uses — no test-only or manual-DB
 * resume path.
 */
export async function decisionRoutes(app: FastifyInstance) {
  app.get("/decisions", async (request) => {
    const pending = await repos.decisionQueue.listPending(request.workspaceId!);

    const decisions = await Promise.all(
      pending.map(async (entry) => {
        const approvalRequests = await repos.approvalRequests.listByDecisionQueueEntry(entry.id);
        return { entry, approvalRequest: approvalRequests[0] ?? null };
      }),
    );

    return { decisions };
  });

  app.post<{ Body: RespondBody }>("/decisions/respond", async (request, reply) => {
    const userId = request.userId!;
    const { approvalRequestId, kind, narrowedScope, rationale } = request.body;

    const approvalRequest = await requireApprovalRequestInWorkspace(approvalRequestId, request.workspaceId!);
    if (!approvalRequest) {
      reply.code(404);
      return { error: "ApprovalRequest not found" };
    }

    try {
      const response = await repos.decisionResponses.create({
        approvalRequestId,
        decisionQueueEntryId: approvalRequest.decisionQueueEntryId,
        respondedBy: userId,
        kind,
        narrowedScope: narrowedScope ?? null,
        rationale: rationale ?? null,
      });

      const result = await resolveDecisionResponse(
        {
          approvalRequests: repos.approvalRequests,
          decisionResponses: repos.decisionResponses,
          executionGrants: repos.executionGrants,
          decisionQueue: repos.decisionQueue,
          waitConditions: repos.waitConditions,
        },
        { approvalRequestId, decisionResponseId: response.id, ownerRef: userId },
      );

      // A denial must cancel the protected Work it was about, exactly as the runtime's own approval loop does (`respondToWorkApproval`): otherwise a denied capsule stays paused-but-alive.
      if (result.outcome === "REJECTED" && approvalRequest.taskCapsuleId) {
        const capsule = await repos.taskCapsules.getById(approvalRequest.taskCapsuleId);
        if (capsule?.workNodeId) await repos.work.setWorkNodeValidity(capsule.workNodeId, "CANCEL", "APPROVAL_DENIED");
        if (capsule) await repos.taskCapsules.setValidity(capsule.id, "CANCEL");
      }

      return { result };
    } catch (error) {
      if (error instanceof NotFoundError) {
        reply.code(404);
        return { error: error.message };
      }
      reply.code(400);
      return { error: error instanceof Error ? error.message : "Unable to respond to decision" };
    }
  });

  // PC-09 — Decision Queue product UX. "Defer" reuses the real, already-
  // existing DecisionQueueStatus value BATCHED (never a new enum) — a
  // real decision the phase's own instruction asked for ("model defer as
  // waiting if semantically correct... do not add enums unnecessarily").
  // "Resolve" is the generic acknowledgment path for a real
  // DecisionQueueEntry that never had an ApprovalRequest at all (a plain
  // ASK_USER/USER_DECISION_REQUIRED entry, RR-09/PR27/PC-10) — there is
  // no approve/reject/narrow-scope question to answer for those, only
  // "I've seen this and handled it."
  app.post<{ Params: { id: string }; Body: { expectedVersion: number } }>("/decisions/:id/defer", async (request, reply) => {
    const entry = await requireDecisionQueueEntryInWorkspace(request.params.id, request.workspaceId!);
    if (!entry) {
      reply.code(404);
      return { error: "DecisionQueueEntry not found" };
    }
    try {
      const updated = await repos.decisionQueue.updateStatus(request.params.id, request.body.expectedVersion, { status: "BATCHED" });
      return { entry: updated };
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) {
        reply.code(409);
        return { error: error.message };
      }
      throw error;
    }
  });

  app.post<{ Params: { id: string }; Body: { expectedVersion: number } }>("/decisions/:id/resolve", async (request, reply) => {
    const entry = await requireDecisionQueueEntryInWorkspace(request.params.id, request.workspaceId!);
    if (!entry) {
      reply.code(404);
      return { error: "DecisionQueueEntry not found" };
    }
    try {
      const updated = await repos.decisionQueue.updateStatus(request.params.id, request.body.expectedVersion, {
        status: "RESOLVED",
        resolvedAt: new Date(),
      });
      return { entry: updated };
    } catch (error) {
      if (error instanceof ConcurrencyConflictError) {
        reply.code(409);
        return { error: error.message };
      }
      throw error;
    }
  });
}
