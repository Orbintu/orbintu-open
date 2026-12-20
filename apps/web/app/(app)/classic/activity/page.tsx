"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getDecisions, getOpenLoops, getPortfolio, UnauthenticatedError } from "@/lib/api";
import type { Decision, OpenLoop, Portfolio } from "@/lib/types";
import { DecisionList } from "@/components/DecisionList";
import { OpenLoopList } from "@/components/OpenLoopList";
import { OpenLoopCreate } from "@/components/OpenLoopCreate";
import { UpcomingList } from "@/components/UpcomingList";
import { NeedList } from "@/components/NeedList";
import { PageHeader, SectionHeader } from "@/components/ui/PageHeader";

const RECENT_OUTCOMES_LIMIT = 10;

/**
 * UI-07 — Activity answers "what changed, what's waiting, what needs
 * a decision." Three visually distinct registers on one page:
 * Decisions get real tactility (.surface-decision — they need a real
 * answer); Waiting (Open Loops + Upcoming) stays deliberately still —
 * no shadow, no motion, a plain tonal card, since waiting on
 * something outside your control isn't itself an alarm; Recent
 * outcomes reads as settled — quiet divided rows, not celebrated.
 */
export default function ActivityPage() {
  const router = useRouter();
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [openLoops, setOpenLoops] = useState<OpenLoop[]>([]);
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    try {
      const [decisionsResult, openLoopsResult, portfolioResult] = await Promise.all([getDecisions(), getOpenLoops(), getPortfolio()]);
      setDecisions(decisionsResult.decisions);
      setOpenLoops(openLoopsResult.openLoops);
      setPortfolio(portfolioResult.portfolio);
      setLoadError(false);
    } catch (error) {
      if (error instanceof UnauthenticatedError) {
        router.push("/login");
        return;
      }
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    // Deferred one tick: the initial load sets state after the request settles, not synchronously inside the effect.
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  if (loadError) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
        <p role="alert" className="text-sm" style={{ color: "var(--danger-foreground)" }}>
          Couldn&apos;t reach the API. Is it running at {process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000"}?
        </p>
      </main>
    );
  }

  if (loading || !portfolio) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
        <div className="flex flex-col gap-2" role="status" aria-label="Loading Activity">
          <div className="skeleton h-7 w-32" />
          <div className="skeleton h-4 w-64" />
          <div className="skeleton mt-6 h-20 w-full" />
        </div>
      </main>
    );
  }

  const recentOutcomes = [...portfolio.completedOutcomes].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()).slice(0, RECENT_OUTCOMES_LIMIT);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
      <PageHeader title="Activity" subtitle="What needs a decision, what you're waiting on, and what's recently settled." />

      <DecisionList decisions={decisions} onResponded={load} />

      <section className="flex flex-col gap-6">
        <SectionHeader title="Waiting" />
        <div className="flex flex-col gap-6">
          <UpcomingList items={portfolio.upcoming} onChanged={load} />
          <OpenLoopList openLoops={openLoops} onChanged={load} />
          <OpenLoopCreate onCreated={load} />
        </div>
      </section>

      <NeedList title="Recent outcomes" needs={recentOutcomes} />
    </main>
  );
}
