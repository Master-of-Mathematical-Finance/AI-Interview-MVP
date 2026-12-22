import Link from "next/link";

import { SavedAnswers } from "@/components/interview/saved-answers";
import { Icon } from "@/components/ui/icons";
import type { KeyProblem } from "@/lib/openai-key";

const REASON = {
  rejected: "OpenAI didn't accept your key, so your interview couldn't be scored. Enter a working key to score it.",
  missing: "Scoring needs your OpenAI key, and this tab has none. Enter it to score your interview.",
};

/** The end of an interview that couldn't be scored: why, what to do next, and the answers that are saved. */
export function Unscored({
  problem,
  keyHref,
  onRetry,
  onNew,
  ...saved
}: {
  /** What is wrong with the key; null for a passing failure. */
  problem: KeyProblem;
  keyHref: string;
  onRetry: () => void;
  onNew: () => void;
} & React.ComponentProps<typeof SavedAnswers>) {
  return (
    <div className="card">
      <div className="sum-wait" role="alert">
        <h2>Not scored yet</h2>
        <p>
          {problem ? REASON[problem] : "We couldn't score your interview just now. Try again in a moment."} Your answers
          are saved.
        </p>
        <div className="btns">
          {problem ? (
            <Link className="btn btn--primary" href={keyHref}>
              Enter your OpenAI key
            </Link>
          ) : null}
          <button type="button" className={`btn btn--${problem ? "ghost" : "primary"}`} onClick={onRetry}>
            <Icon name="repeat" /> Try scoring again
          </button>
          <button type="button" className="btn btn--ghost" onClick={onNew}>
            <Icon name="mic" /> New interview
          </button>
        </div>
      </div>
      <h3 className="sum-sub">Your saved answers</h3>
      <SavedAnswers {...saved} />
    </div>
  );
}
