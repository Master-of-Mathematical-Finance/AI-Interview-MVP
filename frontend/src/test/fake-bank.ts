import { vi } from "vitest";

import type { BankQuestion, QuestionMark, QuestionSource } from "@/lib/bank";
import type { BankApi } from "@/lib/use-bank";

/** Test helper: a question with sensible defaults. */
export function question(overrides: Partial<BankQuestion> & { id: string }): BankQuestion {
  return {
    slug: overrides.id,
    source: "interview",
    topic: "quant",
    difficulty: null,
    prompt: `Question ${overrides.id}`,
    firm: "RBC",
    role: null,
    round: null,
    title: null,
    hint: null,
    solution: null,
    ...overrides,
  };
}

export const INTERVIEW: BankQuestion[] = [
  question({
    id: "q1",
    topic: "behavioral",
    firm: "AON",
    role: "Intern",
    round: "Round 1",
    prompt: "Tell me about yourself.",
  }),
  question({
    id: "q2",
    topic: "quant",
    firm: "RBC",
    role: "Quant Analyst",
    round: "Superday",
    prompt: "Price a call option.",
  }),
  question({ id: "q3", topic: "markets", firm: "RBC", prompt: "Where are rates going?" }),
  question({ id: "q4", topic: "quant", firm: "TD", prompt: "Expected flips until two heads?" }),
];

export const TEASERS: BankQuestion[] = [
  question({
    id: "t1",
    source: "brainteaser",
    topic: "brainteasers",
    firm: null,
    difficulty: 1,
    title: "The 100 lockers",
    prompt: "<p>There are $100$ lockers.</p>",
    hint: "How many times is locker n toggled?",
    solution: "<p>Only the <strong>perfect squares</strong> stay open.</p>",
    follow_ups: ["Which lockers were toggled exactly twice?", "What about $n$ lockers?"],
  }),
  question({
    id: "t2",
    source: "brainteaser",
    topic: "brainteasers",
    firm: null,
    difficulty: 5,
    title: "Ants on a triangle",
    prompt: "Three ants.",
  }),
];

const mark = (id: string, solved: boolean, saved: boolean): QuestionMark => ({
  question_id: id,
  solved,
  saved,
  solved_at: solved ? "2026-12-01T00:00:00Z" : null,
  saved_at: saved ? "2026-12-01T00:00:00Z" : null,
});

export function fakeBankApi({
  marks = [mark("q2", true, false), mark("q3", false, true)],
  interview = INTERVIEW,
}: { marks?: QuestionMark[]; interview?: BankQuestion[] } = {}) {
  return {
    questions: vi.fn(async (source: QuestionSource) => (source === "brainteaser" ? TEASERS : interview)),
    marks: vi.fn(async () => marks),
    setMark: vi.fn(async (id: string, update: { solved?: boolean; saved?: boolean }) =>
      mark(id, Boolean(update.solved), Boolean(update.saved)),
    ),
  } satisfies BankApi;
}
