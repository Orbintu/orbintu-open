import type { NeedRepository, NeedRow, UpdateNeedInput } from "@orbintu/db";
import { NotFoundError } from "@orbintu/db";
import type { NeedStatus } from "@orbintu/domain";
import { assertLegalNeedTransition } from "./need-transitions.js";
import { IllegalTransitionError } from "./errors.js";

export interface TransitionNeedInput extends Omit<UpdateNeedInput, "status"> {
  to: NeedStatus;
}

/**
 * Applies a validated Need status transition. Validation happens before
 * any database call: an illegal transition throws IllegalTransitionError
 * without ever reaching NeedRepository.updateWithVersion, so a rejected
 * request can never partially apply.
 *
 * `expectedVersion` is forwarded to the repository's optimistic
 * concurrency check as-is — a stale version still surfaces as
 * ConcurrencyConflictError from @orbintu/db, this function does not
 * swallow or reinterpret it.
 *
 * This function only executes a transition it is told to make. It never
 * decides *when* a Need should move — that judgment belongs to ORBI
 * (O/R/B/I), not the Need Runtime.
 */
export async function transitionNeed(
  needs: Pick<NeedRepository, "getById" | "updateWithVersion">,
  id: string,
  expectedVersion: number,
  input: TransitionNeedInput,
): Promise<NeedRow> {
  const current = await needs.getById(id);
  if (!current) throw new NotFoundError("Need", id);

  assertLegalNeedTransition(current.status, input.to);

  const { to, ...rest } = input;
  return needs.updateWithVersion(id, expectedVersion, { ...rest, status: to });
}

/**
 * INTEL-9 — the ONE controlled exception to "COMPLETED is terminal".
 * `NEED_TRANSITIONS` stays exactly as frozen (a generic `transitionNeed`
 * still refuses to leave COMPLETED); reopening is a separate, explicit,
 * audited act (the caller records why) that returns a completed Need to
 * UNDERSTANDING under normal optimistic concurrency, so O re-reasons it
 * from current state. History (the completion record, Requirements,
 * Evidence, Work, runs) is untouched — the Need row is the only thing that moves.
 */
export async function reopenNeed(
  needs: Pick<NeedRepository, "getById" | "updateWithVersion">,
  id: string,
  expectedVersion: number,
): Promise<NeedRow> {
  const current = await needs.getById(id);
  if (!current) throw new NotFoundError("Need", id);
  if (current.status !== "COMPLETED") throw new IllegalTransitionError("Need", current.status, "UNDERSTANDING");
  return needs.updateWithVersion(id, expectedVersion, { status: "UNDERSTANDING" });
}
