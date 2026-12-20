"use client";

import { useEffect, useState } from "react";
import { declareGenuineWorkProduct, getFounderReport, type FounderReportLite } from "@/lib/product";

/**
 * Founder/developer-only. Renders nothing unless the API has founder mode on. Lets the LOGGED-IN person say "this is genuine work I actually need done"
 * — the statement and time are recorded against them; nothing here can be set by a script or a test flag.
 */
export function FounderPanel({ needId }: { needId: string }) {
  const [report, setReport] = useState<FounderReportLite | null | undefined>(undefined);
  const [statement, setStatement] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = () => getFounderReport(needId).then(setReport).catch(() => setReport(null));
  useEffect(() => { void load(); }, [needId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!report) return null;
  const declared = report.need.declaration;
  return (
    <section aria-labelledby="founder-h" className="rounded-md border p-3 text-sm" style={{ borderColor: "var(--border-strong)" }}>
      <h2 id="founder-h" className="text-heading">Founder mode</h2>
      {declared ? (
        <p>Declared as genuine work on {new Date(declared.declaredAt).toLocaleString()}: “{declared.statement}”. Semantic supplier: {report.semanticSupplier.supplier}{report.semanticSupplier.models[0] ? ` (${report.semanticSupplier.models[0]})` : ""}.</p>
      ) : (
        <form className="flex flex-col gap-2" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await declareGenuineWorkProduct(needId, statement); await load(); } catch { setError("That was not accepted. Only your own request from the product can be marked as genuine work."); } }}>
          <label htmlFor="founder-statement">This is genuine work I actually need done, because:</label>
          <input id="founder-statement" value={statement} onChange={(e) => setStatement(e.target.value)} className="rounded-md border px-2 py-1" style={{ borderColor: "var(--border-strong)" }} />
          <button type="submit" disabled={!statement.trim()} className="self-start rounded-md border px-3 py-1.5 disabled:opacity-60" style={{ borderColor: "var(--border-strong)" }}>Mark as genuine work</button>
          {error ? <p role="alert">{error}</p> : null}
        </form>
      )}
    </section>
  );
}
