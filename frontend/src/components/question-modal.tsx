"use client";

import { useEffect, useState } from "react";

import { DifficultyPill } from "@/components/bank-ui";
import { MathText } from "@/components/math-text";
import { RichText } from "@/components/rich-text";
import { Icon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { type BankQuestion, topicName } from "@/lib/bank";
import type { MarkSets } from "@/lib/bank-filter";
import type { MarkKind } from "@/lib/use-bank";

/** A hint or solution: blurred and hidden from assistive tech until the student opens it. */
function Reveal({ kind, html }: { kind: "hint" | "solution"; html: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`reveal reveal--${kind}${open ? "" : " is-locked"}`}>
      <button className="reveal__head" type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name={kind === "hint" ? "bulb" : "check"} /> {kind === "hint" ? "Hint" : "Solution"}
        <span className="reveal__hint">
          {open ? "Click to hide" : kind === "hint" ? "Click to reveal" : "Try it first, then click to reveal"}
        </span>
      </button>
      <div className="reveal__body" aria-hidden={!open} inert={!open}>
        <RichText html={html} />
      </div>
    </div>
  );
}

export interface QuestionModalProps {
  question: BankQuestion;
  /** The list prev/next moves through (the filtered list, or all brain teasers). */
  pool: readonly BankQuestion[];
  marks: MarkSets;
  /** `button` is where the confetti starts. */
  onToggle: (kind: MarkKind, button: Element) => void;
  onGo: (id: string) => void;
  onPractise: () => void;
  onClose: () => void;
}

function Meta({ q }: { q: BankQuestion }) {
  return (
    <>
      <span>{q.firm}</span>
      {q.role ? (
        <>
          <span className="sep" />
          <span>{q.role}</span>
        </>
      ) : null}
      {q.round ? (
        <>
          <span className="sep" />
          <span>{q.round}</span>
        </>
      ) : null}
    </>
  );
}

/** "Likely follow-ups": what an interviewer tends to ask next. */
export function FollowUps({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <div className="qd__section-title">Likely follow-ups</div>
      <ul className="followups">
        {items.map((item, i) => (
          <li key={i}>
            {/* One flex item, so maths doesn't get the list's gap around it. */}
            <span>
              <MathText text={item} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function QuestionModal({ question: q, pool, marks, onToggle, onGo, onPractise, onClose }: QuestionModalProps) {
  const index = pool.findIndex((o) => o.id === q.id);
  const prev = index > 0 ? pool[index - 1] : undefined;
  const next = index >= 0 ? pool[index + 1] : undefined;
  const solved = marks.solved.has(q.id);
  const saved = marks.saved.has(q.id);
  const isTeaser = q.source === "brainteaser";
  const related = pool.filter((o) => o.id !== q.id && o.topic === q.topic).slice(0, 3);

  // ← and → move through the list, unless the student is typing.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft" && prev) onGo(prev.id);
      if (event.key === "ArrowRight" && next) onGo(next.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [prev, next, onGo]);

  return (
    <Modal onClose={onClose} labelledBy="question-title">
      {/* key: a fresh article (and closed reveals) for each question */}
      <article className="qd" key={q.id}>
        <header className="qd__head">
          <div className="qcard__meta">
            <DifficultyPill difficulty={q.difficulty} />
            <span className="tag tag--topic" data-topic={q.topic}>
              {topicName(q.topic)}
            </span>
          </div>
          <h2 className="qd__title" id="question-title">
            {isTeaser ? q.title : "Interview question"}
          </h2>
          {q.firm ? (
            <div className="qcard__meta" style={{ marginTop: 12 }}>
              <Icon name="building" />
              <Meta q={q} />
            </div>
          ) : null}
        </header>
        <div className="qd__body">
          {isTeaser ? (
            <RichText className="qd__prompt" html={q.prompt} />
          ) : (
            <div className="qd__prompt" style={{ whiteSpace: "pre-line" }}>
              <MathText text={q.prompt} />
            </div>
          )}
          {q.hint ? <Reveal kind="hint" html={q.hint} /> : null}
          {q.solution ? (
            <Reveal kind="solution" html={q.solution} />
          ) : (
            <p className="muted small">No model answer yet. Try practising it out loud.</p>
          )}
          <FollowUps items={q.follow_ups ?? []} />
          {related.length ? (
            <div>
              <div className="qd__section-title">Related questions</div>
              <ul className="mini-q-list">
                {related.map((o) => (
                  <li key={o.id}>
                    <button type="button" onClick={() => onGo(o.id)}>
                      <span>
                        <MathText text={o.title ?? o.prompt} />
                      </span>
                      <span className="muted small">{o.firm ?? topicName(o.topic)}</span>
                      <DifficultyPill difficulty={o.difficulty} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <footer className="qd__foot">
          <button
            type="button"
            className={`btn btn--sm btn--ghost${solved ? " is-on" : ""}`}
            aria-pressed={solved}
            onClick={(event) => onToggle("solved", event.currentTarget)}
          >
            <Icon name="check" /> {solved ? "Solved" : "Mark solved"}
          </button>
          <button
            type="button"
            className={`btn btn--sm btn--ghost${saved ? " is-on" : ""}`}
            aria-pressed={saved}
            onClick={(event) => onToggle("saved", event.currentTarget)}
          >
            <Icon name="bookmark" /> {saved ? "Saved" : "Save"}
          </button>
          <button type="button" className="btn btn--sm btn--primary" onClick={onPractise}>
            <Icon name="mic" /> Practise out loud
          </button>
          <span className="spacer" />
          <div className="qd__pager">
            <span className="qd__count">{index >= 0 ? `${index + 1} of ${pool.length}` : ""}</span>
            <button
              type="button"
              className="icon-btn"
              disabled={!prev}
              aria-label="Previous question"
              onClick={() => prev && onGo(prev.id)}
            >
              <Icon name="arrow-left" />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={!next}
              aria-label="Next question"
              onClick={() => next && onGo(next.id)}
            >
              <Icon name="arrow-right" />
            </button>
          </div>
        </footer>
      </article>
    </Modal>
  );
}
