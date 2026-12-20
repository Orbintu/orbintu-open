import { needStatusLabel, needStatusTone } from "@/lib/status-labels";

/** PX-10 — one status-pill shape reused everywhere a human Need status renders. */
export function StatusPill({ status }: { status: string }) {
  return <span className={`status-pill status-pill--${needStatusTone(status)}`}>{needStatusLabel(status)}</span>;
}
