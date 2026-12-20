/** UI-01 — the display-weight title every page/object surface uses exactly once. */
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <h1 className="text-display">{title}</h1>
        {subtitle ? <div className="mt-1 text-sm" style={{ color: "var(--muted-foreground)" }}>{subtitle}</div> : null}
      </div>
      {action}
    </div>
  );
}

/** UI-01 — the one section-heading treatment, with an optional real count. */
export function SectionHeader({ title, count }: { title: string; count?: number }) {
  return (
    <h2 className="text-heading">
      {title}
      {count !== undefined ? <span> ({count})</span> : null}
    </h2>
  );
}
