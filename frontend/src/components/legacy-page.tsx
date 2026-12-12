import "@/app/legacy.css";

/**
 * Wraps a page from the first UI (practice, progress, the realtime interview room and
 * its feedback) while the Superday pages replace them. legacy.css is scoped to
 * `.legacy`, so these pages keep their look without restyling the new shell.
 */
export function LegacyPage({
  className = "page",
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="legacy">
      <div className={className}>{children}</div>
    </div>
  );
}
