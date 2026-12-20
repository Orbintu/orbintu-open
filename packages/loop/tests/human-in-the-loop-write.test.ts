import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type postgres from "postgres";
import type { Repositories } from "@orbintu/db";
import { WorkPatternSchema } from "@orbintu/domain";
import { createDb, createRepositories, requireDatabaseUrl, resetDatabase, seedWorkspace, type Db } from "./helpers.js";
import {
  GrantDeniedError,
  authorizeAndConsumeExecutionGrant,
  deriveFromSingleObservation,
  requestApproval,
  resolveDecisionResponse,
  submitLearningCandidate,
  verifyRequirement,
} from "@orbintu/orbi-core";
import { createRepositoryEditCapability, runRepositoryEditNTU } from "@orbintu/ntu-core";

let dbHandle: { db: Db; sql: postgres.Sql };
let repos: Repositories;
let workspaceId: string;
let userId: string;
let root: string;

beforeAll(() => {
  dbHandle = createDb(requireDatabaseUrl());
  repos = createRepositories(dbHandle.db);
});

afterAll(async () => {
  await dbHandle.sql.end();
});

beforeEach(async () => {
  const seeded = await seedWorkspace(dbHandle.sql);
  workspaceId = seeded.workspaceId;
  userId = seeded.userId;
  root = await mkdtemp(path.join(tmpdir(), "orbintu-hitl-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "index.ts"), "export const buildIsBroken = true; // syntax intact, logic wrong\n");
});

afterEach(async () => {
  await resetDatabase(dbHandle.sql);
  await rm(root, { recursive: true, force: true });
});

/**
 * PR35's Cluster B end-to-end proof: "Prepare this local app for
 * launch" narrows, for this milestone, to "a sandbox edit is useful, a
 * human approves a narrowed scope, and the write-capable NTU executes
 * only what was actually granted." This is deliberately NOT the final
 * software golden path (that is PR52's job) — it is the first complete
 * human-in-the-loop write path, wiring together every real milestone
 * from PR26 (WaitCondition) through PR31 (RepositoryEditCapability)
 * without inventing any new orchestration logic: `runSchedulerLoop`
 * itself needs no changes because a resolved WaitCondition is exactly
 * what already unblocks its next call (see PR26/PR20).
 */
describe("Human-in-the-loop write path — the missing Cluster A gap, closed", () => {
  it("resolves Project -> Need -> Requirement -> sandbox edit -> approval -> NARROWED grant -> write -> Evidence -> Verification -> learning, with authority never outliving the grant", async () => {
    // 1-4. Resolve Need/Requirement (Project/Field/Person context activation
    // is PR21/32/33's own real, already-tested machinery — not re-exercised
    // here to keep this test's focus on the approval/write loop itself).
    const need = await repos.needs.create({ workspaceId, title: "Fix the failing build", status: "EXECUTING" });
    const requirement = await repos.requirements.create({ needId: need.id, description: "The build must pass", status: "UNSATISFIED" });
    const taskCapsule = await repos.taskCapsules.create({
      needId: need.id,
      requirementId: requirement.id,
      owner: "NTU",
      title: "Fix the logic error in src/index.ts",
    });

    // 5-8. O determines a sandbox edit is useful; policy requires
    // approval; a real ApprovalRequest is created and surfaced (this is
    // exactly what apps/api's GET /decisions and POST /decisions/respond
    // drive in the real product — see apps/api/src/routes/decisions.ts).
    const { waitCondition, approvalRequest } = await requestApproval(
      { waitConditions: repos.waitConditions, decisionQueue: repos.decisionQueue, approvalRequests: repos.approvalRequests },
      {
        needId: need.id,
        requirementId: requirement.id,
        taskCapsuleId: taskCapsule.id,
        requestedBy: "ORBI",
        proposedScope: {
          needRef: need.id,
          requirementRef: requirement.id,
          taskCapsuleRef: taskCapsule.id,
          actionClass: "REPOSITORY_EDIT",
          resourceScope: ["src/index.ts", "src/other.ts"],
          allowedOperations: ["EDIT_FILE", "CREATE_FILE"],
          prohibitedOperations: [],
        },
        reason: "The build fails because of a logic error in src/index.ts",
        whatWillHappen: "src/index.ts will be edited to fix the logic error",
        stateObjectId: taskCapsule.id,
        stateObjectType: "TaskCapsule",
        stateVersionSnapshot: taskCapsule.stateVersion,
      },
    );

    // The Need genuinely sleeps: an unresolved AUTHORITY WaitCondition
    // exists — the exact real signal runSchedulerLoop already checks.
    const waiting = await repos.waitConditions.listByNeed(need.id);
    expect(waiting.find((w) => w.id === waitCondition.id)?.resolved).toBe(false);

    // 9. The test user approves a NARROW scope (MODIFY, not APPROVE) —
    // real narrowing, checked structurally: only src/index.ts, only
    // EDIT_FILE (src/other.ts and CREATE_FILE are dropped).
    const decisionResponse = await repos.decisionResponses.create({
      approvalRequestId: approvalRequest.id,
      decisionQueueEntryId: approvalRequest.decisionQueueEntryId,
      respondedBy: userId,
      kind: "MODIFY",
      narrowedScope: {
        needRef: need.id,
        requirementRef: requirement.id,
        taskCapsuleRef: taskCapsule.id,
        actionClass: "REPOSITORY_EDIT",
        resourceScope: ["src/index.ts"],
        allowedOperations: ["EDIT_FILE"],
        prohibitedOperations: [],
      },
    });

    // 10. ExecutionGrant is issued — exactly the narrowed scope, nothing wider.
    const resolution = await resolveDecisionResponse(
      {
        approvalRequests: repos.approvalRequests,
        decisionResponses: repos.decisionResponses,
        executionGrants: repos.executionGrants,
        decisionQueue: repos.decisionQueue,
        waitConditions: repos.waitConditions,
      },
      { approvalRequestId: approvalRequest.id, decisionResponseId: decisionResponse.id, ownerRef: userId },
    );
    expect(resolution.outcome).toBe("GRANTED");
    if (resolution.outcome !== "GRANTED") throw new Error("unreachable");
    const grant = resolution.grant;
    expect(grant.scope.resourceScope).toEqual(["src/index.ts"]);
    expect(grant.scope.allowedOperations).toEqual(["EDIT_FILE"]);

    // 11. Need wakes: the same WaitCondition is now resolved — O would
    // re-evaluate from fresh state on its very next runSchedulerLoop call
    // (unmodified since PR26/PR20 — no new logic was needed for this).
    const wakedWaitCondition = await repos.waitConditions.getById(waitCondition.id);
    expect(wakedWaitCondition?.resolved).toBe(true);

    // 12-14. (O reevaluating state is exercised directly by
    // scheduler-e2e.test.ts; here we drive the write-capable NTU itself,
    // since that is this test's real subject.) The write-capable NTU
    // edits only the authorized file, under the real ExecutionGrant.
    const capability = createRepositoryEditCapability({ authorizedRoot: root, allowedCommands: [] });
    const editResult = await runRepositoryEditNTU(
      {
        needs: repos.needs,
        taskCapsules: repos.taskCapsules,
        ntuRuns: repos.ntuRuns,
        evidence: repos.evidence,
        executionGrants: repos.executionGrants,
        capability,
      },
      {
        taskCapsuleId: taskCapsule.id,
        executionGrantId: grant.id,
        actions: [
          { kind: "WRITE_FILE", path: "src/index.ts", content: "export const buildIsBroken = false;\n" },
          // A write outside the narrowed scope, in the same plan, is denied — not silently dropped.
          { kind: "CREATE_FILE", path: "src/other.ts", content: "export const y = 1;\n" },
        ],
      },
    );

    expect(editResult.actions[0]!.status).toBe("APPLIED");
    expect(editResult.actions[1]!.status).toBe("DENIED");
    const onDisk = await readFile(path.join(root, "src", "index.ts"), "utf-8");
    expect(onDisk).toBe("export const buildIsBroken = false;\n");
    const otherFileExists = await readFile(path.join(root, "src", "other.ts"), "utf-8").catch(() => null);
    expect(otherFileExists).toBeNull();

    // 15. Evidence returns — real, NTU-provenanced.
    expect(editResult.evidence).toHaveLength(1);
    expect(editResult.evidence[0]!.provenanceSource).toBe("NTU");

    // 16-17. Verification Service evaluates the Requirement using that
    // real Evidence — never the NTU run's own completion claim.
    const verification = await verifyRequirement(
      { evidence: repos.evidence, requirements: repos.requirements },
      { requirementId: requirement.id, method: "REPOSITORY_INSPECTION", evidenceRefs: [editResult.evidence[0]!.id] },
    );
    expect(verification.outcome).toBe("VERIFIED");
    const verifiedRequirement = await repos.requirements.getById(requirement.id);
    expect(verifiedRequirement?.status).toBe("VERIFIED");

    // 18. Need is reevaluated separately — verifying a Requirement never
    // itself completes the Need (structural: transitionRequirement has no
    // reference to NeedRepository at all).
    const needAfterVerification = await repos.needs.getById(need.id);
    expect(needAfterVerification?.status).toBe("EXECUTING");

    // 19. A learning candidate may be created from the verified outcome —
    // real, evidence-backed, never automatic authority.
    const draft = deriveFromSingleObservation({
      workspaceId,
      targetType: "WORK_PATTERN",
      proposedChange: "placeholder",
      scope: { level: "PROJECT", scopeRef: need.id },
      observationRef: verification.evidenceRefs[0]!,
    });
    const workPattern = WorkPatternSchema.parse({
      trigger: "A build fails due to a logic error in a single file",
      typicalWorkSequence: ["Edit the file to fix the logic error", "Re-run the build"],
      evidenceRefs: [verification.evidenceRefs[0]!],
      confidence: draft.confidence,
      scope: draft.scope,
    });
    const patternDraft = { ...draft, proposedChange: JSON.stringify(workPattern) };
    const learningResult = await submitLearningCandidate({ learningCandidates: repos.learningCandidates }, patternDraft);
    expect(learningResult.candidate.targetType).toBe("WORK_PATTERN");

    // 20. Authority does NOT persist beyond the grant: the single-use
    // grant is now CONSUMED, and any further write attempt against it
    // fails closed — never silently reused for unrelated future work.
    const consumedGrant = await repos.executionGrants.getById(grant.id);
    expect(consumedGrant?.status).toBe("CONSUMED");

    await expect(
      authorizeAndConsumeExecutionGrant(
        { executionGrants: repos.executionGrants },
        grant.id,
        {
          actionClass: "REPOSITORY_EDIT",
          needRef: need.id,
          requirementRef: requirement.id,
          resourceRefs: ["src/index.ts"],
          operation: "EDIT_FILE",
          currentStateVersion: consumedGrant!.stateVersionSnapshot,
          now: new Date(),
        },
      ),
    ).rejects.toThrow(GrantDeniedError);
  });
});
