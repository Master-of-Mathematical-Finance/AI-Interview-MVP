"use client";

import { MathText } from "@/components/math-text";
import { RichText } from "@/components/rich-text";
import type { BankQuestion } from "@/lib/bank";
import { STAR_PARTS, answeredCount, formatClock, plainText, questionStatus, starCoverage, type CallState } from "@/lib/interview/call";

/** Pieces shared by the voice-agent call and the read-aloud call. */

const STATUS_ARIA = { done: "Answered", skipped: "Skipped", now: "Current question", pending: "Not asked yet" };

export function QuestionText({ question }: { question: BankQuestion }) {
  return question.source === "brainteaser" ? (
    <RichText className="call__question" html={question.prompt} />
  ) : (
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
}: {
  questions: BankQuestion[];
  call: CallState;
  elapsed: number;
  label: string;
  /** What the candidate has said for a question so far. */
  answerText: (index: number) => string;
  onPick: (index: number) => void;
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
          const answer = answerText(i).replace(/\s+/g, " ");
          const snippet = answer.length > 110 ? `${answer.slice(0, 110)}…` : answer;
          const now = i === call.current;
          return (
            <li
              key={q.id}
              className={`qlist__item is-${status}${status === "done" && now ? " is-now" : ""}`}
              role="button"
              tabIndex={0}
              aria-current={now}
              title={now ? "Current question" : "Go to this question"}
              onClick={() => !now && onPick(i)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                if (!now) onPick(i);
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
