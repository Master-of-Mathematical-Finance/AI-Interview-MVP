"use client";

import { useEffect, useId, useState } from "react";

import { PointsList } from "@/components/interview/points-list";
import { Icon } from "@/components/ui/icons";
import type { InterviewApi } from "@/lib/interview/api";
import { boardFromTurns, type BoardPoint } from "@/lib/interview/voice-agent";

/** The question's points from an earlier interview (`from`), hidden until the student asks for them. */
export function LastPoints({ api, from, questionId }: { api: InterviewApi; from: string; questionId: string }) {
  const [points, setPoints] = useState<BoardPoint[] | "failed" | null>(null);
  const [open, setOpen] = useState(false);
  const [tries, setTries] = useState(0);
  const id = useId();
  useEffect(() => {
    let live = true;
    api
      .turns(from)
      .then((turns) => boardFromTurns(turns, questionId))
      .catch(() => "failed" as const)
      .then((result) => {
        if (live) setPoints(result);
      });
    return () => {
      live = false;
    };
  }, [api, from, questionId, tries]);

  if (!points?.length) return null;
  return (
    <section className="last-points" aria-label="Points from last time">
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Icon name={open ? "x" : "eye"} /> {open ? "Hide points from last time" : "Show points from last time"}
      </button>
      <div id={id} hidden={!open}>
        {points === "failed" ? (
          <p className="last-points__failed">
            We couldn&apos;t load them.{" "}
            <button type="button" className="link-btn" onClick={() => setTries(tries + 1)}>
              Try again
            </button>
          </p>
        ) : (
          <PointsList points={points} />
        )}
      </div>
    </section>
  );
}
