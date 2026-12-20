"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getConnectors, getLearningCandidates, getTelemetry, UnauthenticatedError } from "@/lib/api";
import type { ConnectorConnection, LearningCandidate, Telemetry } from "@/lib/types";
import { LearningList } from "@/components/LearningList";
import { PermissionsList } from "@/components/PermissionsList";
import { TelemetryPanel } from "@/components/TelemetryPanel";
import { PageHeader } from "@/components/ui/PageHeader";

/**
 * UI-08 — You is "how ORBINTU works with you," not a settings dump.
 * Two clearly separate registers: Personal (what's been learned about
 * you, what you've given access to — plain language throughout) and,
 * behind a real, opt-in disclosure, Advanced — raw system telemetry
 * with real internal status words (`POSSIBLE: 1`), styled as
 * technical output on purpose so it never bleeds into the normal
 * human-facing experience above it.
 */
export default function YouPage() {
  const router = useRouter();
  const [learning, setLearning] = useState<LearningCandidate[]>([]);
  const [connections, setConnections] = useState<ConnectorConnection[]>([]);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    try {
      const [learningResult, connectorsResult, telemetryResult] = await Promise.all([getLearningCandidates(), getConnectors(), getTelemetry()]);
      setLearning(learningResult.candidates);
      setConnections(connectorsResult.connections);
      setTelemetry(telemetryResult.telemetry);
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

  if (loading) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
        <div className="flex flex-col gap-2" role="status" aria-label="Loading You">
          <div className="skeleton h-7 w-32" />
          <div className="skeleton h-4 w-64" />
          <div className="skeleton mt-6 h-16 w-full" />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
      <PageHeader title="You" subtitle="How ORBINTU works with you." />

      <LearningList candidates={learning} onChanged={load} />
      <PermissionsList connections={connections} onChanged={load} />

      {telemetry ? (
        <details className="group">
          <summary className="text-heading cursor-pointer select-none list-none" style={{ color: "var(--muted-foreground)" }}>
            <span className="inline-block transition-transform group-open:rotate-90">›</span> Advanced
          </summary>
          <div className="mt-3">
            <TelemetryPanel telemetry={telemetry} />
          </div>
        </details>
      ) : null}
    </main>
  );
}
