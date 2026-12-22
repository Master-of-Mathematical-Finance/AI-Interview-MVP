import Link from "next/link";

import { Icon } from "@/components/ui/icons";

/** The live interviewer couldn't start, or the call dropped: why, and how to carry on. Nothing switches by itself. */
export function VoiceStopped({
  reason,
  keyHref,
  canRecord,
  busy,
  onRetry,
  onContinue,
}: {
  reason: string;
  /** Where to enter the OpenAI key, when that is what's wrong. */
  keyHref: string | null;
  /** Whether this browser can take answers without the live interviewer. */
  canRecord: boolean;
  busy: boolean;
  onRetry: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="card sum-wait" role="alert">
      <h2>The live interviewer isn&apos;t connected</h2>
      <p>{reason}</p>
      <p>
        Anything you&apos;ve already said is kept.{" "}
        {canRecord
          ? "Without the live interviewer, questions are read aloud one by one."
          : "To answer without the live interviewer, open this page in Chrome, Edge or Safari."}
      </p>
      <div className="btns">
        {keyHref ? (
          <Link className="btn btn--primary" href={keyHref}>
            Enter your OpenAI key
          </Link>
        ) : null}
        <button type="button" className={`btn btn--${keyHref ? "ghost" : "primary"}`} disabled={busy} onClick={onRetry}>
          <Icon name="repeat" /> {busy ? "Trying again…" : "Try again"}
        </button>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onContinue}>
          {canRecord ? "Continue without the live interviewer" : "See the questions or end"}
        </button>
      </div>
    </div>
  );
}
