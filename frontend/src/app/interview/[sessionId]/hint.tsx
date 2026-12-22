"use client";

import { useEffect, useId, useState } from "react";

import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import type { InterviewApi } from "@/lib/interview/api";

/** How long the student goes without speaking or typing before a hint is offered. */
export const HINT_AFTER_MS = 30_000;
/** A hint being restored waits this long: screen readers announce only what changes in a region they already know. */
export const ANNOUNCE_AFTER_MS = 100;

export interface Hints {
  /** The hints asked for so far, by question id: what became of each. */
  asked: Record<string, "loading" | "failed" | { text: string; shown: boolean }>;
  /** Loads a question's hint and shows it, or shows and hides the one loaded. */
  press: (questionId: string) => Promise<void>;
}

/** The interview's hints: kept above the call, so they stay when the call reconnects or goes on without the live interviewer. */
export function useHints(api: InterviewApi, sessionId: string): Hints {
  const [asked, setAsked] = useState<Hints["asked"]>({});
  return {
    asked,
    async press(id) {
      const put = (hint: Hints["asked"][string]) => setAsked((all) => ({ ...all, [id]: hint }));
      const hint = asked[id];
      if (hint === "loading") return;
      if (hint && hint !== "failed") return put({ ...hint, shown: !hint.shown });
      put("loading");
      try {
        put({ text: await api.hint(sessionId, id), shown: true });
      } catch {
        put("failed");
      }
    },
  };
}

/**
 * A question's hint: nothing until the student has been stuck for a while, then
 * a button. Mounted once per visit to a question (its `key`), so each starts over.
 */
export function Hint({
  hints,
  questionId,
  speaking,
  answer,
  disabled,
}: {
  hints: Hints;
  questionId: string;
  /** The student is speaking now. */
  speaking: boolean;
  /** What they have typed or dictated: any change is them at work. */
  answer: string;
  /** The question can't be answered now: the wait doesn't run. */
  disabled: boolean;
}) {
  const [stuck, setStuck] = useState(false);
  const [ready, setReady] = useState(false);
  const textId = useId();
  const asked = hints.asked[questionId];
  const hint = typeof asked === "object" ? asked : null;

  useEffect(() => {
    if (speaking || disabled) return;
    const timer = setTimeout(() => setStuck(true), HINT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [speaking, disabled, answer]);

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  // Always there, so that a screen reader announces what appears in it.
  return (
    <div className="call__hint" aria-live="polite">
      {ready && (asked || stuck) ? (
        <>
          {asked === "failed" ? <p>Couldn&apos;t load the hint. You can carry on without it.</p> : null}
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            aria-expanded={Boolean(hint?.shown)}
            aria-controls={hint?.shown ? textId : undefined}
            aria-disabled={asked === "loading" || undefined} // not `disabled`: that would drop the keyboard's focus
            onClick={() => void hints.press(questionId)}
          >
            <Icon name="bulb" />
            {asked === "loading"
              ? "Loading the hint…"
              : asked === "failed"
                ? "Try again"
                : hint?.shown
                  ? "Hide hint"
                  : "Show hint"}
          </button>
          {hint?.shown ? (
            <p id={textId}>
              <MathText text={hint.text} />
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
