/**
 * Shown instead of scoring when some answers couldn't be saved: scoring reads
 * the saved transcript, so it waits until everything is in.
 */
export function SaveRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="call__unsaved" role="alert">
      <span>
        Some of your answers couldn&apos;t be saved, so the interview can&apos;t be scored yet. Check your connection,
        then try again.
      </span>
      <button type="button" className="btn btn--primary btn--sm" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
