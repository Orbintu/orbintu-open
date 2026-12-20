"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getResponsibilityDetail, UnauthenticatedError } from "@/lib/api";
import type { ResponsibilityDetail } from "@/lib/types";
import { responsibilityStatusLabel, commitmentStatusLabel } from "@/lib/status-labels";
import { PageHeader, SectionHeader } from "@/components/ui/PageHeader";

/**
 * PC-17/UI-09 — a Responsibility answers "what ongoing obligation am
 * I carrying." Calmer than a Need on purpose: quiet divided rows
 * rather than cards, plain-language status throughout — an ongoing
 * obligation is not itself an item to complete. Shows real
 * Commitments (deadlines/recurring obligations) — never a fabricated
 * list of Needs, since no real `Need -> Responsibility` link exists
 * anywhere in this platform yet
 * (`apps/api/src/routes/responsibilities.ts`'s own doc comment).
 */
export default function ResponsibilityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [detail, setDetail] = useState<ResponsibilityDetail | null>(null);
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(() => {
    getResponsibilityDetail(id)
      .then(setDetail)
      .catch((error) => {
        if (error instanceof UnauthenticatedError) {
          router.push("/login");
          return;
        }
        setNotFound(true);
      });
  }, [id, router]);

  useEffect(() => {
    load();
  }, [load]);

  if (notFound) {
    return (
      <main className="mx-auto w-full max-w-2xl px-6 py-10">
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
          Responsibility not found.
        </p>
        <Link href="/world" className="btn-quiet px-0 underline">
          Back to World
        </Link>
      </main>
    );
  }

  if (!detail) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
        <div className="flex flex-col gap-2" role="status" aria-label="Loading Responsibility">
          <div className="skeleton h-7 w-48" />
          <div className="skeleton h-4 w-32" />
        </div>
      </main>
    );
  }

  const { responsibility, commitments } = detail;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-10">
      <div>
        <Link href="/world" className="btn-quiet px-0 text-sm">
          &larr; Back to World
        </Link>
        <div className="mt-2">
          <PageHeader
            title={responsibility.title}
            subtitle={
              <>
                {responsibility.description ? <span>{responsibility.description} · </span> : null}
                {responsibilityStatusLabel(responsibility.status)}
              </>
            }
          />
        </div>
      </div>

      <section className="flex flex-col gap-3">
        <SectionHeader title="Commitments" count={commitments.length} />
        {commitments.length === 0 ? (
          <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
            No Commitments yet.
          </p>
        ) : (
          <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border-subtle)" }}>
            {commitments.map((commitment) => (
              <li key={commitment.id} className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm">{commitment.description}</p>
                  <span className="text-metadata shrink-0">{commitmentStatusLabel(commitment.status)}</span>
                </div>
                {commitment.dueAt ? <p className="text-metadata mt-0.5">Due {new Date(commitment.dueAt).toLocaleDateString()}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
