"use client";

import { useId, useState } from "react";
import { createOpenLoop } from "@/lib/api";

/**
 * LPR-05 — the real place an Open Loop actually gets created. A
 * person can now say "I'm waiting on X from Y" directly, rather than
 * only ever seeing an Open Loop the runtime happened to create.
 */
export function OpenLoopCreate({ onCreated }: { onCreated: () => void }) {
  const whatId = useId();
  const waitingOnId = useId();
  const [open, setOpen] = useState(false);
  const [what, setWhat] = useState("");
  const [waitingOn, setWaitingOn] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmedWhat = what.trim();
    const trimmedWaitingOn = waitingOn.trim();
    if (!trimmedWhat || !trimmedWaitingOn || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await createOpenLoop(trimmedWhat, trimmedWaitingOn);
      setWhat("");
      setWaitingOn("");
      setOpen(false);
      onCreated();
    } catch {
      setError("Couldn't add that.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn-quiet self-start px-0 underline">
        + Add something you&apos;re waiting on
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <label htmlFor={whatId} className="sr-only">
        What are you waiting on
      </label>
      <input
        id={whatId}
        type="text"
        autoFocus
        placeholder="What (e.g. Landlord to confirm lease renewal)"
        value={what}
        onChange={(e) => setWhat(e.target.value)}
        disabled={submitting}
        className="rounded-md border px-2 py-1.5 text-sm"
        style={{ borderColor: "var(--border-subtle)", background: "var(--surface-2)" }}
      />
      <label htmlFor={waitingOnId} className="sr-only">
        Waiting on whom or what
      </label>
      <div className="flex gap-2">
        <input
          id={waitingOnId}
          type="text"
          placeholder="Waiting on (e.g. landlord email reply)"
          value={waitingOn}
          onChange={(e) => setWaitingOn(e.target.value)}
          disabled={submitting}
          className="flex-1 rounded-md border px-2 py-1.5 text-sm"
          style={{ borderColor: "var(--border-subtle)", background: "var(--surface-2)" }}
        />
        <button type="submit" disabled={submitting || !what.trim() || !waitingOn.trim()} className="btn-primary shrink-0">
          Add
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={submitting} className="btn-secondary shrink-0">
          Cancel
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm" style={{ color: "var(--danger-foreground)" }}>
          {error}
        </p>
      ) : null}
    </form>
  );
}
