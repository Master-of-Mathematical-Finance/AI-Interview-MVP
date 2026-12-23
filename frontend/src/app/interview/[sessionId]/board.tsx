"use client";

import { useEffect, useRef, useState } from "react";

import { numbered, PointItem, pointLabel } from "@/components/interview/points-list";
import { STAR_PARTS, starCoverage, starPart } from "@/lib/interview/call";
import type { BoardPoint } from "@/lib/interview/voice-agent";

/**
 * When a point is written: a moment into the speech that makes it, or after a
 * while if no speech comes. Tests that don't exercise it set both to 0.
 */
export const writeTiming = { speakingMs: 1000, unspokenMs: 4000 };

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * What the interviewer has written for a question: its hints and the key points
 * of the answer, each a moment after it starts to say it. Mounted once per visit
 * to a question (its `key`), so what was there already shows at once.
 */
export function Board({
  points,
  behavioral,
  said,
  speaking = false,
}: {
  points: BoardPoint[];
  /** The points go under Situation, Task, Action and Result. */
  behavioral: boolean;
  /** What the student has said, which ticks off the parts of a behavioural answer. */
  said: string;
  /** The interviewer is speaking now. */
  speaking?: boolean;
}) {
  const [before] = useState(points.length);
  const [written, setWritten] = useState(points.length);
  /** When each point is written: set again once, by the first speech after it comes. */
  const due = useRef(points.map(() => ({ at: 0, spoken: true })));
  useEffect(() => {
    const now = Date.now();
    while (due.current.length < points.length) due.current.push({ at: now + writeTiming.unspokenMs, spoken: false });
    if (speaking)
      due.current = due.current.map((d) => (d.spoken ? d : { at: now + writeTiming.speakingMs, spoken: true }));
    if (written >= points.length) return;
    const timer = setTimeout(() => setWritten(written + 1), due.current[written].at - now);
    return () => clearTimeout(timer);
  }, [written, speaking, points.length]);

  const latestRef = useRef<HTMLLIElement>(null);
  const added = written > before;
  useEffect(() => {
    if (added) latestRef.current?.scrollIntoView?.({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }, [added, written]);

  const shown = numbered(points.slice(0, written)).map(({ point, number }, i) => {
    const { part, text } = behavioral ? starPart(point.text) : { text: point.text };
    return {
      part,
      label: pointLabel(point.kind, number),
      item: (
        <PointItem
          key={point.key}
          ref={i === written - 1 ? latestRef : undefined}
          kind={point.kind}
          number={number}
          text={text}
          code={point.code}
          className={i >= before ? "is-new" : ""}
        />
      ),
    };
  });
  const loose = shown.filter((p) => !p.part);
  const covered = starCoverage(said);

  return (
    <section className="board" aria-label="Board">
      {behavioral ? (
        <>
          <h2>Answer with STAR, in about 90 seconds</h2>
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
        </>
      ) : null}
      {loose.length ? <ul className="board__list">{loose.map((l) => l.item)}</ul> : null}
      {/* Short: the interviewer is saying the point itself at this moment. */}
      <p className="board__label" role="status">
        {added ? `${shown[shown.length - 1].label} is on the board.` : ""}
      </p>
    </section>
  );
}
