"use client";

import { useEffect, useId, useRef, useState } from "react";

import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import type { InterviewApi } from "@/lib/interview/api";

/** How long the student goes without speaking or typing before a hint is offered. */
export const HINT_AFTER_MS = 30_000;

export interface Hints {
  /** The hints asked for so far, by question id. */
  opened: Record<string, { text: string; shown: boolean }>;
  /** Loads a question's hint and shows it. */
  load: (questionId: string) => Promise<void>;
  toggle: (questionId: string) => void;
}

/** The interview's hints: kept above the call, so they stay when the call reconnects or goes on without the live interviewer. */
export function useHints(api: InterviewApi, sessionId: string): Hints {
  const [opened, setOpened] = useState<Hints["opened"]>({});
  // Those being loaded: asked for again (after a reconnect, say), the same request is waited for.
  const loading = useRef(new Map<string, Promise<void>>());
  return {
    opened,
    load(id) {
      const load = async () => {
        try {
          const text = await api.hint(sessionId, id);
          setOpened((all) => ({ ...all, [id]: { text, shown: true } }));
        } finally {
          loading.current.delete(id);
        }
      };
      const request = loading.current.get(id) ?? load();
      loading.current.set(id, request);
      return request;
    },
    toggle: (id) => setOpened((all) => ({ ...all, [id]: { ...all[id], shown: !all[id].shown } })),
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
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const textId = useId();
  const hint = hints.opened[questionId];

  useEffect(() => {
    if (speaking || disabled) return;
    const timer = setTimeout(() => setStuck(true), HINT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [speaking, disabled, answer]);

  const press = async () => {
    if (hint) return hints.toggle(questionId);
    if (state === "loading") return; // not `disabled`: that would drop the keyboard's focus
    setState("loading");
    try {
      await hints.load(questionId);
      setState("idle");
    } catch {
      setState("failed");
    }
  };

  // Always there, so that a screen reader announces what appears in it.
  return (
    <div className="call__hint" aria-live="polite">
      {hint || stuck ? (
        <>
          {state === "failed" ? <p>Couldn&apos;t load the hint. You can carry on without it.</p> : null}
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            aria-expanded={Boolean(hint?.shown)}
            aria-controls={hint?.shown ? textId : undefined}
            aria-disabled={state === "loading" || undefined}
            onClick={() => void press()}
          >
            <Icon name="bulb" />
            {state === "loading"
              ? "Loading the hint…"
              : state === "failed"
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
