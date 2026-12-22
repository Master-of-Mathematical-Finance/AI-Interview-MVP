import Link from "next/link";

import { Icon } from "@/components/ui/icons";

/** The live interviewer couldn't start, or the call dropped: why, and how to carry on. Nothing switches by itself. */
export function VoiceStopped({
  reason,
  keyHref,
  busy,
  onRetry,
  onContinue,
}: {
  reason: string;
  /** Where to enter the OpenAI key, when that is what's wrong. */
  keyHref: string | null;
  busy: boolean;
  onRetry: () => void;
  onContinue: () => void;
}) {
  return (
    <div className="card sum-wait" role="alert">
      <h2>The live interviewer isn&apos;t connected</h2>
      <p>{reason}</p>
      <p>
        Anything you&apos;ve already said is kept. Without the live interviewer, questions are read aloud one by one.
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
          Continue without the live interviewer
        </button>
      </div>
    </div>
  );
}
