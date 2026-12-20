"use client";

import { useState } from "react";
import { deferDecision, resolveDecision, respondToDecision } from "@/lib/api";
import type { Decision } from "@/lib/types";
import { SectionHeader } from "@/components/ui/PageHeader";

/**
 * The real "Needs You" surface. PC-09 found a real, significant gap:
 * this component only ever rendered entries that had a real
 * `ApprovalRequest` — every plain `DecisionQueueEntry` (a
 * `USER_DECISION_REQUIRED` return, an `ASK_USER` scheduler
 * termination, RR-09's own USER/SHARED work routing) was silently
 * invisible, exactly the failure mode the phase's own instruction
 * names: "User-owned and Shared Work must surface here... rather than
 * disappearing." Every real, still-pending entry now renders,
 * regardless of whether it carries an ApprovalRequest.
 *
 * UI-07 — every real Decision gets the `.surface-decision`
 * high-tactility treatment (hard 2px accent border + real shadow),
 * clearly separated from the quiet, still Waiting section below it:
 * a Decision genuinely needs your judgment, a wait condition does
 * not.
 */
export function DecisionList({ decisions, onResponded }: { decisions: Decision[]; onResponded: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null);

  async function respond(approvalRequestId: string, kind: "APPROVE" | "REJECT") {
    setBusyId(approvalRequestId);
    try {
      await respondToDecision({ approvalRequestId, kind });
      onResponded();
    } finally {
      setBusyId(null);
    }
  }

  async function defer(entryId: string, expectedVersion: number) {
    setBusyId(entryId);
    try {
      await deferDecision(entryId, expectedVersion);
      onResponded();
    } finally {
      setBusyId(null);
    }
  }

  async function markHandled(entryId: string, expectedVersion: number) {
    setBusyId(entryId);
    try {
      await resolveDecision(entryId, expectedVersion);
      onResponded();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title="Needs your decision" count={decisions.length} />
      {decisions.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
          Nothing waiting on you.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {decisions.map(({ entry, approvalRequest }) => (
            <li key={entry.id} className="surface-decision p-4 text-sm">
              {approvalRequest ? (
                <>
                  <p className="font-medium">{approvalRequest.reason}</p>
                  <p className="mt-1" style={{ color: "var(--muted-foreground)" }}>
                    {approvalRequest.whatWillHappen}
                  </p>
                  <p className="text-metadata mt-1">
                    Scope: {approvalRequest.actionClass} on {approvalRequest.scope.resourceScope.join(", ") || "(no resources named)"} —{" "}
                    {approvalRequest.scope.allowedOperations.join(", ")}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button type="button" disabled={busyId === approvalRequest.id} onClick={() => respond(approvalRequest.id, "APPROVE")} aria-label={`Approve: ${approvalRequest.reason}`} className="btn-primary">
                      Approve
                    </button>
                    <button type="button" disabled={busyId === approvalRequest.id} onClick={() => respond(approvalRequest.id, "REJECT")} aria-label={`Reject: ${approvalRequest.reason}`} className="btn-secondary">
                      Reject
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="font-medium">{entry.summary}</p>
                  <p className="text-metadata mt-1">{entry.status === "BATCHED" ? "Deferred" : "Needs your input"}</p>
                  <div className="mt-3 flex gap-2">
                    <button type="button" disabled={busyId === entry.id} onClick={() => markHandled(entry.id, entry.stateVersion)} aria-label={`Mark handled: ${entry.summary}`} className="btn-primary">
                      Mark handled
                    </button>
                    {entry.status !== "BATCHED" && (
                      <button type="button" disabled={busyId === entry.id} onClick={() => defer(entry.id, entry.stateVersion)} aria-label={`Defer: ${entry.summary}`} className="btn-secondary">
                        Defer
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
