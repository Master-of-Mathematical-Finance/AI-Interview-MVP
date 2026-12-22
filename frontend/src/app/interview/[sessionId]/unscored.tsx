import Link from "next/link";

import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import type { BankQuestion } from "@/lib/bank";
import { plainText } from "@/lib/interview/call";
import type { KeyProblem } from "@/lib/openai-key";

const REASON = {
  rejected: "OpenAI didn't accept your key, so your interview couldn't be scored. Enter a working key to score it.",
  missing: "Scoring needs your OpenAI key, and this tab has none. Enter it to score your interview.",
};

/** The end of an interview that couldn't be scored: why, what to do next, and the answers that are saved. */
export function Unscored({
  problem,
  questions,
  answers,
  keyHref,
  onRetry,
  onNew,
}: {
  /** What is wrong with the key; null for a passing failure. */
  problem: KeyProblem;
  questions: BankQuestion[];
  /** The candidate's saved answers, by question id. */
  answers: Record<string, string>;
  keyHref: string;
  onRetry: () => void;
  onNew: () => void;
}) {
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
            <Icon name="repeat" /> Try again
          </button>
          <button type="button" className="btn btn--ghost" onClick={onNew}>
            <Icon name="mic" /> New interview
          </button>
        </div>
      </div>
      <h3 className="sum-sub">Your saved answers</h3>
      <div className="sum-qs">
        {questions.map((q, i) => (
          <details key={q.id} className="sum-q" open={Boolean(answers[q.id])}>
            <summary>
              <span className="n">{String(i + 1).padStart(2, "0")}</span>
              <span className="t">{plainText(q.title ?? q.prompt)}</span>
            </summary>
            <div className="fb__body sum-q__answer">
              {q.title ? (
                <div className="sum-q__prompt">
                  <MathText text={q.prompt} />
                </div>
              ) : null}
              <p>{answers[q.id] || "No answer recorded."}</p>
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
