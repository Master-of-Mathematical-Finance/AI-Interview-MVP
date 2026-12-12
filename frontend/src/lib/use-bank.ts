"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { BankQuestion, QuestionMark, QuestionSource } from "@/lib/bank";
import type { MarkSets } from "@/lib/bank-filter";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";

export type MarkKind = "solved" | "saved";

/** The API calls the question pages make; injected in tests. */
export interface BankApi {
  questions(source: QuestionSource): Promise<BankQuestion[]>;
  marks(): Promise<QuestionMark[]>;
  setMark(questionId: string, update: Partial<Record<MarkKind, boolean>>): Promise<QuestionMark>;
}

export const bankApi: BankApi = {
  questions: (source) => authedApiFetch<BankQuestion[]>(`/api/v1/questions?source=${source}`),
  marks: () => authedApiFetch<QuestionMark[]>("/api/v1/me/marks"),
  setMark: (questionId, update) =>
    authedApiFetch<QuestionMark>(`/api/v1/me/marks/${encodeURIComponent(questionId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    }),
};

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; questions: BankQuestion[] };

export interface Bank {
  load: Load;
  marks: MarkSets;
  /** Flips a mark, optimistically. Resolves to the new value, or throws (and reverts). */
  toggle(questionId: string, kind: MarkKind): Promise<boolean>;
  retry(): void;
}

function marksToSets(marks: QuestionMark[]): MarkSets {
  return {
    solved: new Set(marks.filter((m) => m.solved).map((m) => m.question_id)),
    saved: new Set(marks.filter((m) => m.saved).map((m) => m.question_id)),
  };
}

function withMark(sets: MarkSets, id: string, kind: MarkKind, on: boolean): MarkSets {
  const next = new Set(sets[kind]);
  if (on) next.add(id);
  else next.delete(id);
  return { ...sets, [kind]: next };
}

/** One source of the question bank plus the student's solved and saved marks. */
export function useBank(source: QuestionSource, api: BankApi = bankApi): Bank {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [marks, setMarksState] = useState<MarkSets>({ solved: new Set(), saved: new Set() });
  const [attempt, setAttempt] = useState(0);
  // The latest marks, readable synchronously when a toggle starts.
  const marksRef = useRef(marks);
  const setMarks = useCallback((next: MarkSets) => {
    marksRef.current = next;
    setMarksState(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.questions(source), api.marks()]).then(
      ([questions, marks]) => {
        if (cancelled) return;
        setLoad({ state: "ready", questions });
        setMarks(marksToSets(marks));
      },
      (error: unknown) => {
        if (cancelled) return;
        setLoad({
          state: "error",
          message: error instanceof Error ? error.message : "Could not load the questions.",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, source, attempt, setMarks]);

  const toggle = useCallback(
    async (questionId: string, kind: MarkKind) => {
      const on = !marksRef.current[kind].has(questionId);
      setMarks(withMark(marksRef.current, questionId, kind, on));
      try {
        await api.setMark(questionId, { [kind]: on });
        return on;
      } catch (error) {
        setMarks(withMark(marksRef.current, questionId, kind, !on));
        throw error;
      }
    },
    [api, setMarks],
  );

  const retry = useCallback(() => {
    setLoad({ state: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  return useMemo(() => ({ load, marks, toggle, retry }), [load, marks, toggle, retry]);
}
