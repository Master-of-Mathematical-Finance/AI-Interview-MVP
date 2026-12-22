"use client";

import { useEffect, useRef, useState } from "react";

import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import { STAR_PARTS, starCoverage, type StarPart } from "@/lib/interview/call";
import type { BoardPoint } from "@/lib/interview/voice-agent";

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** The part of a behavioural answer a point names ("Action: …"), and the rest of it. */
function starPart(text: string): { part?: StarPart; text: string } {
  const [, name, rest] = /^\s*(situation|task|action|result)s?\s*:\s*([\s\S]+)$/i.exec(text) ?? [];
  return name ? { part: name.toLowerCase() as StarPart, text: rest[0].toUpperCase() + rest.slice(1) } : { text };
}

/**
 * What the interviewer has put up for a question: its hints and the key points
 * of the answer, each dropping in as it is said. Mounted once per visit to a
 * question (its `key`), so what was there already doesn't drop in again.
 */
export function Board({
  points,
  behavioral,
  said,
  onHint,
  hintDisabled,
}: {
  points: BoardPoint[];
  /** The points go under Situation, Task, Action and Result. */
  behavioral: boolean;
  /** What the student has said, which ticks off the parts of a behavioural answer. */
  said: string;
  /** Asks the interviewer for a hint. Without it (no live interviewer) there is no button. */
  onHint?: () => void;
  hintDisabled?: boolean;
}) {
  const [before] = useState(points.length);
  const latestRef = useRef<HTMLLIElement>(null);
  const added = points.length > before;
  useEffect(() => {
    if (added) latestRef.current?.scrollIntoView?.({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [added, points.length]);

  const counts = { hint: 0, point: 0 };
  const shown = points.map((point, i) => {
    const number = ++counts[point.kind];
    const { part, text } = behavioral ? starPart(point.text) : { text: point.text };
    const latest = i === points.length - 1;
    const label = `${point.kind === "point" ? "Key point" : "Hint"} ${number}`;
    return {
      part,
      label,
      item: (
        <li
          key={point.key}
          ref={latest ? latestRef : undefined}
          className={`board__item board__item--${point.kind}${latest ? " is-latest" : ""}${i >= before ? " is-new" : ""}`}
        >
          <span className="board__mark" aria-hidden="true">
            {point.kind === "point" ? number : <Icon name="bulb" />}
          </span>
          <p>
            <span className="board__label">{label}: </span>
            <MathText text={text} />
          </p>
        </li>
      ),
    };
  });
  const loose = shown.filter((p) => !p.part);
  const covered = starCoverage(said);

  return (
    <section className="board" aria-label="Board">
      <div className="board__head">
        <h2>{behavioral ? "Answer with STAR, in about 90 seconds" : "Board"}</h2>
        {onHint ? (
          <button type="button" className="btn btn--ghost btn--sm" disabled={hintDisabled} onClick={onHint}>
            <Icon name="bulb" /> Show hint
          </button>
        ) : null}
      </div>
      {behavioral ? (
        <ol className="board__star">
          {STAR_PARTS.map((p) => {
            const own = shown.filter((point) => point.part === p.key);
            return (
              <li key={p.key} className={covered[p.key] ? "is-hit" : undefined}>
                <h3>
                  {p.name} <span>~{p.seconds}s</span>
                </h3>
                {own.length ? <ul className="board__list">{own.map((o) => o.item)}</ul> : <p>{p.hint}</p>}
              </li>
            );
          })}
        </ol>
      ) : null}
      {loose.length ? <ul className="board__list">{loose.map((l) => l.item)}</ul> : null}
      {!points.length && onHint ? (
        <p className="board__empty">
          As you talk, the interviewer&apos;s hints and key points appear here and stay. Stuck? Ask for a hint out loud,
          or press Show hint.
        </p>
      ) : null}
      {/* Short: the interviewer is saying the point itself at this moment. */}
      <p className="board__label" role="status">
        {added ? `${shown[shown.length - 1].label} is on the board.` : ""}
      </p>
    </section>
  );
}
