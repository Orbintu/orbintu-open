import type { FileResource } from "@/lib/types";
import { provenanceSourceLabel } from "@/lib/status-labels";
import { SectionHeader } from "@/components/ui/PageHeader";

/**
 * PC-07/UI-06 — Resources are informational, not active work: quiet
 * metadata rows, no card emphasis, name reads as the primary
 * identity and everything else stays secondary. Shows every real
 * field `FileRepository` actually has (scope, `availability`,
 * `sensitivity`, `permission`, `freshness`). Deliberately does not
 * claim whether a File has been "used as Evidence" — no real link
 * exists between a File and any Evidence row in this platform (see
 * `apps/api/src/routes/files.ts`'s own doc comment) — stated
 * explicitly rather than silently omitted, per PC-07's own
 * instruction: "Resource existence != Evidence. Keep that
 * distinction visible."
 *
 * PC-04 — "Why does this Resource exist" renders `provenanceSource`
 * (a real, optional `FileRow` column) when it is actually known.
 */
export function FileList({ files }: { files: FileResource[] }) {
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader title="Files" count={files.length} />
      {files.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--muted-foreground)" }}>
          No files registered yet.
        </p>
      ) : (
        <ul className="flex flex-col divide-y" style={{ borderColor: "var(--border-subtle)" }}>
          {files.map((file) => (
            <li key={file.id} className="py-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">{file.name}</p>
                {file.sensitivity === "SENSITIVE" ? <span className="status-pill status-pill--attention shrink-0">Sensitive</span> : null}
              </div>
              <p className="text-metadata mt-0.5">
                {file.availability} · fresh as of {new Date(file.freshness).toLocaleDateString()}
                {file.permission ? ` · ${file.permission}` : ""}
                {file.provenanceSource ? ` · ${provenanceSourceLabel(file.provenanceSource)}` : ""}
              </p>
              <p className="text-metadata mt-0.5 italic">Whether this has been used as Evidence is not tracked.</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
