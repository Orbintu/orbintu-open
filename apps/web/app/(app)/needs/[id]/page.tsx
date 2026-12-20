"use client";

import { use, useState } from "react";
import Link from "next/link";
import { getNeedView, pauseNeedProduct, resumeNeedProduct, stopNeedProduct } from "@/lib/product";
import { StateBadge, LoadState } from "@/components/product/Cards";
import { DecisionCardView } from "@/components/product/Decision";
import { EvidenceList, ExecutionPanel } from "@/components/product/Evidence";
import { NeedCorrection } from "@/components/product/Correction";
import { useExpertMode, useProductView } from "@/components/product/hooks";
import { WhyButton } from "@/components/product/Why";
import { FounderPanel } from "@/components/product/FounderPanel";
import { InterpretationReviewCard } from "@/components/product/InterpretationReview";

/**
 * The Need view: current reality, what needs to become true, what ORBINTU is doing,
 * what needs you, what it is waiting for, what proves the result — in plain language.
 * Expert mode discloses internal state on the same runtime; product mode is the default.
 */
export default function NeedPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [expert, setExpert] = useExpertMode();
  const { data: need, error, reload } = useProductView(() => getNeedView(id, expert), [id, expert]);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);

  async function run(name: string, fn: () => Promise<unknown>) {
    setBusy(name); setActionError(null);
    try { await fn(); await reload(); } catch { setActionError("That did not go through. Nothing was changed."); } finally { setBusy(null); setConfirmStop(false); }
  }

  if (!need) return <main className="mx-auto max-w-3xl px-4 py-6"><LoadState error={error} retry={reload} what="request" /></main>;
  const btn = "rounded-md border px-3 py-1.5 text-sm disabled:opacity-60";
  const bs = { borderColor: "var(--border-strong)" } as const;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
      <header className="flex flex-col gap-2">
        <p className="text-xs"><Link href="/" className="underline">Home</Link>{need.projectId ? <> / <Link href={`/projects/${need.projectId}`} className="underline">{need.projectTitle}</Link></> : null}</p>
        <div className="flex flex-wrap items-center gap-3"><h1 className="text-display">{need.title}</h1><StateBadge state={need.state} label={need.stateLabel} /></div>
        <p role="status" aria-live="polite" className="text-sm">{need.line}</p>
        <div className="flex flex-wrap items-center gap-2">
          {need.controls.canPause ? <button type="button" disabled={busy !== null} onClick={() => run("pause", () => pauseNeedProduct(id))} className={btn} style={bs}>Pause</button> : null}
          {need.controls.canResume ? <button type="button" disabled={busy !== null} onClick={() => run("resume", () => resumeNeedProduct(id))} className={btn} style={bs}>Resume</button> : null}
          {need.controls.canStop ? (confirmStop
            ? <><span className="text-sm">Stop this for good?</span><button type="button" disabled={busy !== null} onClick={() => run("stop", () => stopNeedProduct(id))} className={btn} style={{ ...bs, color: "var(--danger-foreground)" }}>Yes, stop</button><button type="button" onClick={() => setConfirmStop(false)} className={btn} style={bs}>Keep going</button></>
            : <button type="button" disabled={busy !== null} onClick={() => setConfirmStop(true)} className={btn} style={bs}>Stop</button>) : null}
          <WhyButton type="NEED" id={need.needId} label="Why is ORBI doing this?" />
        </div>
        {need.controls.note && (need.controls.canStop || need.controls.canPause) ? <p className="text-xs" style={{ color: "var(--muted-foreground)" }}>{need.controls.note}</p> : null}
        {actionError ? <p role="alert" className="text-sm" style={{ color: "var(--danger-foreground)" }}>{actionError}</p> : null}
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={expert} onChange={(e) => setExpert(e.target.checked)} /> Show technical details</label>
      </header>

      <InterpretationReviewCard needId={id} onDone={reload} />

      {need.needsFromYou.length > 0 ? (
        <section aria-labelledby="s-you" className="flex flex-col gap-2"><h2 id="s-you" className="text-heading">Needs from you</h2>{need.needsFromYou.map((d) => <DecisionCardView key={d.decisionId} card={d} onDone={reload} />)}</section>
      ) : null}

      <section aria-labelledby="s-real" className="flex flex-col gap-1"><h2 id="s-real" className="text-heading">Current reality</h2><p className="text-sm">{need.currentReality}</p></section>

      <section aria-labelledby="s-true" className="flex flex-col gap-2"><h2 id="s-true" className="text-heading">What needs to become true</h2>
        {need.whatNeedsToBecomeTrue.length === 0 ? <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>ORBI has not worked out what needs to become true yet.</p> : (
          <ul className="flex flex-col gap-1 text-sm">{need.whatNeedsToBecomeTrue.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline gap-2"><span aria-hidden="true" className="w-4">{r.glyph}</span><span>{r.text}</span><span className="text-xs" style={{ color: "var(--muted-foreground)" }}>— {r.label}{r.provedBy ? `: ${r.provedBy}` : ""}</span><WhyButton type="REQUIREMENT" id={r.id} label="Why?" /></li>
          ))}</ul>)}
      </section>

      {need.currentlyWorking.length > 0 ? (
        <section aria-labelledby="s-work" className="flex flex-col gap-2"><h2 id="s-work" className="text-heading">Currently working</h2>
          <ul className="flex flex-col gap-1 text-sm">{need.currentlyWorking.map((w) => <li key={w.title}><span className="font-medium">{w.title}</span> — {w.status}. <span style={{ color: "var(--muted-foreground)" }}>{w.detail}</span></li>)}</ul></section>
      ) : null}

      {need.execution.length > 0 ? <section aria-labelledby="s-exec" className="flex flex-col gap-2"><h2 id="s-exec" className="text-heading">What ORBINTU is allowed to do</h2><ExecutionPanel items={need.execution} /></section> : null}

      {need.waiting.length > 0 ? (
        <section aria-labelledby="s-wait" className="flex flex-col gap-2"><h2 id="s-wait" className="text-heading">Waiting</h2>
          <ul className="flex flex-col gap-1 text-sm">{need.waiting.map((w) => <li key={w.what}><span className="font-medium">Waiting for:</span> {w.what}<br /><span style={{ color: "var(--muted-foreground)" }}>{w.wakesWhen}</span></li>)}</ul></section>
      ) : null}

      <section aria-labelledby="s-ev" className="flex flex-col gap-2"><h2 id="s-ev" className="text-heading">What proves it</h2><EvidenceList items={need.evidence} expert={expert} /></section>

      <section aria-labelledby="s-act" className="flex flex-col gap-2"><h2 id="s-act" className="text-heading">Recent activity</h2>
        {need.recentActivity.length === 0 ? <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>Nothing has happened yet.</p> : (
          <ol className="flex flex-col gap-2 text-sm">{need.recentActivity.map((a, i) => <li key={a.at + i}><span className="font-medium">{a.heading}</span> <span className="text-xs" style={{ color: "var(--muted-foreground)" }}>{a.ago}</span><br />{a.text}</li>)}</ol>)}
      </section>

      <section aria-labelledby="s-fix" className="flex flex-col gap-2"><h2 id="s-fix" className="text-heading">Not right?</h2><NeedCorrection needId={need.needId} onDone={reload} /></section>

      {expert && need.expert ? (
        <section aria-labelledby="s-exp" className="card flex flex-col gap-1 p-3 text-xs"><h2 id="s-exp" className="text-heading">Technical details</h2>
          <p>Need status: {need.expert.needStatus} (version {need.expert.stateVersion})</p><p>Requirements: {need.expert.requirementIds.join(", ") || "—"}</p><p>Task capsules: {need.expert.taskCapsuleIds.join(", ") || "—"}</p><p>Grants: {need.expert.grantIds.join(", ") || "—"}</p>
        </section>
      ) : null}
      <FounderPanel needId={need.needId} />
    </main>
  );
}
