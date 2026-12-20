"use client";

import Link from "next/link";
import { EmptyState, } from "@/components/ui/EmptyState";
import { stateTone, type NeedCard, type OutcomeCard, type ProductState } from "@/lib/product";

const GLYPH: Record<ProductState, string> = { RECEIVED: "•", UNDERSTANDING: "…", READY: "▸", WORKING: "▸", WAITING: "◷", NEEDS_YOU: "!", VERIFYING: "◔", BLOCKED: "■", PAUSED: "❚❚", COMPLETE: "✓", STOPPED: "×" };

/** A state is always words AND a glyph — colour is never the only signal. */
export function StateBadge({ state, label }: { state: ProductState; label: string }) {
  return <span className={`status-pill status-pill--${stateTone(state)}`}><span aria-hidden="true">{GLYPH[state]}&nbsp;</span>{label}</span>;
}

export function NeedCardRow({ card }: { card: NeedCard }) {
  return (
    <li className="card flex flex-col gap-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={`/needs/${card.needId}`} className="text-sm font-medium underline-offset-2 hover:underline">{card.title}</Link>
        <StateBadge state={card.state} label={card.stateLabel} />
      </div>
      <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>{card.line}</p>
      {card.waitingFor ? <p className="text-sm"><span className="font-medium">Waiting for:</span> {card.waitingFor.what}<br /><span style={{ color: "var(--muted-foreground)" }}>{card.waitingFor.wakesWhen}</span></p> : null}
      {card.projectTitle ? <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>Project: {card.projectTitle}</p> : null}
    </li>
  );
}

export function NeedSection({ title, cards, empty }: { title: string; cards: NeedCard[]; empty?: string }) {
  if (cards.length === 0 && !empty) return null;
  return (
    <section aria-labelledby={`sec-${title}`} className="flex flex-col gap-2">
      <h2 id={`sec-${title}`} className="text-heading">{title} <span>({cards.length})</span></h2>
      {cards.length === 0 ? <EmptyState message={empty!} /> : <ul className="flex flex-col gap-2">{cards.map((c) => <NeedCardRow key={c.needId} card={c} />)}</ul>}
    </section>
  );
}

export function OutcomeSection({ outcomes }: { outcomes: OutcomeCard[] }) {
  if (outcomes.length === 0) return null;
  return (
    <section aria-labelledby="sec-outcomes" className="flex flex-col gap-2">
      <h2 id="sec-outcomes" className="text-heading">Recent outcomes <span>({outcomes.length})</span></h2>
      <ul className="flex flex-col gap-2">
        {outcomes.map((o) => (
          <li key={o.needId} className="card flex flex-col gap-1 p-3">
            <Link href={`/needs/${o.needId}`} className="text-sm font-medium underline-offset-2 hover:underline">✓ {o.title}</Link>
            <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>Verified: {o.verified.length ? o.verified.join(" · ") : "closed after checking"}</p>
            <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>{new Date(o.completedAt).toLocaleString()}{o.projectTitle ? ` · ${o.projectTitle}` : ""}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A specific, honest failure — never a bare "Something went wrong". */
export function LoadState({ error, retry, what }: { error: "NOT_FOUND" | "FAILED" | null; retry: () => void; what: string }) {
  if (!error) return <p role="status" className="text-sm" style={{ color: "var(--muted-foreground)" }}>Loading {what}…</p>;
  if (error === "NOT_FOUND") return <p role="alert" className="text-sm">This {what} was not found — it may belong to someone else or no longer exist.</p>;
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
      <p>Unable to load {what}. ORBINTU&apos;s service did not answer.</p>
      <button type="button" onClick={retry} className="rounded-md border px-3 py-1.5 text-sm" style={{ borderColor: "var(--border-strong)" }}>Try again</button>
    </div>
  );
}
