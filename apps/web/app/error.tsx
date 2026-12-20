"use client";

import { useState } from "react";

/**
 * UI-11 — the real ORBINTU route-error boundary, replacing Next.js's
 * generic default. Never a dead end: a real Retry action (Next's own
 * `reset()`), and technical detail (the raw error message/digest)
 * only behind an opt-in disclosure — never shown by default, never
 * hidden entirely.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [showDetail, setShowDetail] = useState(false);

  return (
    <main className="flex min-h-svh w-full items-center justify-center px-6 py-10">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <p className="text-sm font-bold tracking-tight">ORBINTU</p>
        <h1 className="text-display">Something went wrong.</h1>
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
          This page hit a real error. You can try again.
        </p>
        <button type="button" onClick={() => reset()} className="btn-primary mt-2">
          Retry
        </button>
        <details className="mt-2 w-full text-left" open={showDetail} onToggle={(e) => setShowDetail(e.currentTarget.open)}>
          <summary className="text-metadata cursor-pointer select-none text-center">Technical details</summary>
          <p className="text-mono mt-2 break-words text-xs" style={{ color: "var(--muted-foreground)" }}>
            {error.message}
            {error.digest ? ` (${error.digest})` : ""}
          </p>
        </details>
      </div>
    </main>
  );
}
