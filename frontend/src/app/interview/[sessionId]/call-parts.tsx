"use client";

import { MathText } from "@/components/math-text";
import type { BankQuestion } from "@/lib/bank";
import {
  STAR_PARTS,
  answeredCount,
  formatClock,
  plainText,
  questionStatus,
  starCoverage,
  type CallState,
} from "@/lib/interview/call";
import type { UnplacedTurn } from "@/lib/interview/voice-agent";

/** Pieces shared by the voice-agent call and the read-aloud call. */

const STATUS_ARIA = { done: "Answered", skipped: "Skipped", now: "Current question", pending: "Not asked yet" };

/** A question as written: prompts are plain text with maths, brain teasers too. */
/** Asks which question a turn answered, when nothing the app heard can tell. */
/**
 * Asks which question an unplaced turn answered. `choice` is an index into the
 * turn's choices, or null when the candidate leaves it out.
 */
export function PlaceAnswer({
  turn,
  quote,
  onPlace,
}: {
  turn: UnplacedTurn;
  /** Shows what was said: not while the call is live, which has no transcript on screen. */
  quote: boolean;
  onPlace: (itemId: string, choice: number | null) => void;
}) {
  return (
    <div className="call__place" role="group" aria-label="Which question was this answer for?">
      <p>
        {quote ? (
          <>
            You were moving between questions as you said this. Which question was it for? <q>{turn.text}</q>
          </>
        ) : (
          "You were moving between questions as you spoke. Which question was that answer for?"
        )}
      </p>
      <div className="call__place-choices">
        {turn.choices.map((c, i) => (
          <button key={i} type="button" className="btn btn--ghost btn--sm" onClick={() => onPlace(turn.key, i)}>
            {c.label}
          </button>
        ))}
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPlace(turn.key, null)}>
          Leave it out
        </button>
      </div>
    </div>
  );
}

export function QuestionText({ question }: { question: BankQuestion }) {
  return (
    <div className="call__question">
      <MathText text={question.prompt} />
    </div>
  );
}

export function StarBoard({ text }: { text: string }) {
  const hit = starCoverage(text);
  return (
    <div className="star">
      <div className="star__head">
        <span>Answer with STAR</span>
        <span>about 90 seconds</span>
      </div>
      <ol className="star__grid">
        {STAR_PARTS.map((p) => (
          <li key={p.key} className={`star__part${hit[p.key] ? " is-hit" : ""}`} data-k={p.key}>
            <div className="star__top">
              <b>{p.letter}</b>
              <span>{p.name}</span>
              <em>~{p.seconds}s</em>
            </div>
            <p>{p.hint}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The question list: progress, answers so far, and a way to jump to any question. */
export function QuestionRail({
  questions,
  call,
  elapsed,
  label,
  answerText,
  onPick,
  disabled = false,
  disabledTitle = "Saving your answer…",
}: {
  questions: BankQuestion[];
  call: CallState;
  elapsed: number;
  label: string;
  /** What the candidate has said for a question so far, where the list shows it (the live call doesn't). */
  answerText?: (index: number) => string;
  onPick: (index: number) => void;
  /** While an answer is being saved: the screen can't move until it is in. */
  disabled?: boolean;
  /** Why the questions can't be picked now, shown on each. */
  disabledTitle?: string;
}) {
  return (
    <aside className="call__rail">
      <div className="call__railhead">
        <span>Questions</span>
        <span className="call__count">
          {answeredCount(call)}/{questions.length}
        </span>
      </div>
      <ol className="qlist" aria-label="Questions">
        {questions.map((q, i) => {
          const status = questionStatus(call, i);
          const answer = (answerText?.(i) ?? "").replace(/\s+/g, " ");
          const snippet = answer.length > 110 ? `${answer.slice(0, 110)}…` : answer;
          const now = i === call.current;
          const pick = () => {
            if (!now && !disabled) onPick(i);
          };
          return (
            <li
              key={q.id}
              className={`qlist__item is-${status}${status === "done" && now ? " is-now" : ""}`}
              role="button"
              tabIndex={0}
              aria-current={now}
              aria-disabled={disabled && !now ? true : undefined}
              title={now ? "Current question" : disabled ? disabledTitle : "Go to this question"}
              onClick={pick}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                pick();
              }}
            >
              <div className="qlist__top">
                <span className="qlist__n">{String(i + 1).padStart(2, "0")}</span>
                <span className="qlist__box" role="img" aria-label={STATUS_ARIA[status]}>
                  <svg viewBox="0 0 14 14" aria-hidden="true">
                    <rect x="1" y="1" width="12" height="12" rx="3.5" />
                    {status === "done" ? (
                      <path className="qlist__draw" d="M3.5 7.5 6 10l4.5-5.5" pathLength={1} />
                    ) : null}
                  </svg>
                </span>
              </div>
              <p className="qlist__q">{plainText(q.title ?? q.prompt)}</p>
              {snippet ? <p className="qlist__a">{snippet}</p> : null}
              {status === "skipped" ? <p className="qlist__a">Skipped</p> : null}
            </li>
          );
        })}
      </ol>
      <div className="call__railfoot">
        <span className="call__meta">
          <span className="call__rec" />
          <span>{formatClock(elapsed)}</span>
        </span>
        <span className="call__meta">{label}</span>
      </div>
    </aside>
  );
}
