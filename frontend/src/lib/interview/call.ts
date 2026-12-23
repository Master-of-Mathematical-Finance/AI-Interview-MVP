/**
 * The mock interview call as plain data: which question is on screen, which
 * are answered, and where Submit and Skip go next. The screen renders this;
 * keeping it pure makes the flow easy to test.
 */

import { splitMath } from "@/lib/math";

import type { SpeechIntro } from "./api";

export interface Answer {
  text: string;
}

export interface CallState {
  /** Index of the question on screen. */
  current: number;
  /** Answers by question index. */
  answers: (Answer | undefined)[];
  /** Questions that have been on screen. */
  seen: number[];
  /** Every question is answered or the last was skipped: time to score. */
  finished: boolean;
}

export type QuestionStatus = "done" | "now" | "skipped" | "pending";

export function startCall(count: number): CallState {
  return { current: 0, answers: Array.from({ length: count }), seen: count ? [0] : [], finished: count === 0 };
}

function show(state: CallState, index: number): CallState {
  return {
    ...state,
    current: index,
    seen: state.seen.includes(index) ? state.seen : [...state.seen, index],
  };
}

/** Saves the answer and moves to the next unanswered question after this one. */
export function submitAnswer(state: CallState, answer: Answer): CallState {
  const answers = state.answers.with(state.current, answer);
  let next = state.current + 1;
  while (next < answers.length && answers[next]) next++;
  const saved = { ...state, answers };
  return next >= answers.length ? { ...saved, finished: true } : show(saved, next);
}

/** Moves on without saving; skipping the last question ends the interview. */
export function skipQuestion(state: CallState): CallState {
  const next = state.current + 1;
  return next >= state.answers.length ? { ...state, finished: true } : show(state, next);
}

/** Jumps to any question; answering it again replaces the earlier answer. */
export function goToQuestion(state: CallState, index: number): CallState {
  if (index < 0 || index >= state.answers.length || index === state.current) return state;
  return show(state, index);
}

export function questionStatus(state: CallState, index: number): QuestionStatus {
  if (state.answers[index]) return "done";
  if (index === state.current) return "now";
  return state.seen.includes(index) ? "skipped" : "pending";
}

export const answeredCount = (state: CallState) => state.answers.filter(Boolean).length;

/** What the interviewer says before a question, by its place in the interview. */
export function introFor(index: number, count: number): SpeechIntro {
  if (index === 0) return "first";
  return index === count - 1 ? "last" : "next";
}

export const INTRO_TEXT: Record<SpeechIntro, string> = {
  none: "",
  first: "Hi, thanks for joining. Let's get started. ",
  next: "Next question. ",
  last: "Last question. ",
};

/**
 * A question's `$maths$` as plain words, for the rail and for speech. Prompts
 * and titles are plain text (only brain-teaser solutions are HTML), so `<` and
 * `>` are maths and stay as written, and so do the dollars of amounts ("$30").
 */
export function plainText(text: string): string {
  return withoutMarkup(
    splitMath(text)
      .map((segment) => segment.value.replace(/\\\$/g, "$"))
      .join(""),
  );
}

/** Text without LaTeX's commands, braces and scripts. */
export function withoutMarkup(text: string): string {
  return text
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}_^]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A score as it is shown. Scores are stored from 0 to 10; the student reads them out of 100. */
export const outOf100 = (score: number) => Math.round(score * 10);

// By the number shown, so a 70 always reads as one.
export function verdict(score: number): string {
  const shown = outOf100(score);
  if (shown >= 85) return "Excellent";
  if (shown >= 70) return "Strong answer";
  if (shown >= 55) return "Solid foundation";
  if (shown >= 35) return "Needs work";
  return "Keep practising";
}

export function scoreClass(score: number): "good" | "mid" | "low" {
  const shown = outOf100(score);
  if (shown >= 70) return "good";
  return shown >= 50 ? "mid" : "low";
}

/** About how long an interview takes: answer time plus the reading and a pause. */
export function estimateMinutes(count: number, topic: string): number {
  const answer = topic === "behavioral" ? 90 : 120;
  return Math.max(1, Math.round((count * (answer + 45)) / 60));
}

export const FILLERS = [
  "um",
  "uh",
  "erm",
  "uhm",
  "like",
  "you know",
  "basically",
  "sort of",
  "kind of",
  "i mean",
  "literally",
];

const FILLER_RE = new RegExp(`\\b(${FILLERS.map((f) => f.replace(/ /g, "\\s+")).join("|")})\\b`, "gi");

/** Splits a transcript into plain runs and filler words, to highlight the fillers. */
export function markFillers(text: string): { text: string; filler: boolean }[] {
  const parts: { text: string; filler: boolean }[] = [];
  let last = 0;
  for (const match of text.matchAll(FILLER_RE)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), filler: false });
    parts.push({ text: match[0], filler: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), filler: false });
  return parts;
}

export type StarPart = "situation" | "task" | "action" | "result";

export const STAR_PARTS: { key: StarPart; letter: string; name: string; hint: string; seconds: number }[] = [
  { key: "situation", letter: "S", name: "Situation", hint: "Set the scene: where, when, who.", seconds: 15 },
  { key: "task", letter: "T", name: "Task", hint: "Your responsibility, or the goal.", seconds: 10 },
  {
    key: "action",
    letter: "A",
    name: "Action",
    hint: 'What you did, step by step. Say "I", not "we".',
    seconds: 45,
  },
  {
    key: "result",
    letter: "R",
    name: "Result",
    hint: "The outcome, with a number if you can, and what you learned.",
    seconds: 20,
  },
];

const STAR_CUES: Record<StarPart, string[]> = {
  situation: [
    "when i was",
    "at my",
    "during",
    "while i",
    "last year",
    "last summer",
    "back in",
    "situation",
    "context",
    "at the time",
    "we were",
    "internship",
  ],
  task: [
    "my role",
    "my job",
    "i was responsible",
    "i needed to",
    "i had to",
    "the goal",
    "task",
    "was asked to",
    "my responsibility",
    "objective",
  ],
  action: [
    "i decided",
    "i built",
    "i created",
    "i wrote",
    "i reached out",
    "i talked",
    "i spoke",
    "i proposed",
    "i organized",
    "i organised",
    "i set up",
    "so i",
    "i started",
    "i analysed",
    "i analyzed",
    "i led",
    "first i",
    "then i",
  ],
  result: [
    "as a result",
    "in the end",
    "result",
    "outcome",
    "which led",
    "we ended",
    "percent",
    "%",
    "saved",
    "improved",
    "reduced",
    "increased",
    "learned",
    "learnt",
    "since then",
  ],
};

/** Which STAR parts an answer so far seems to cover, for the live board. */
export function starCoverage(text: string): Record<StarPart, boolean> {
  const t = ` ${text.toLowerCase()} `;
  return {
    situation: STAR_CUES.situation.some((c) => t.includes(c)),
    task: STAR_CUES.task.some((c) => t.includes(c)),
    action: STAR_CUES.action.some((c) => t.includes(c)),
    result: STAR_CUES.result.some((c) => t.includes(c)),
  };
}

/** The part of a behavioural answer a point names ("Action: …"), and the rest of it: some text, not just its code. */
export function starPart(text: string): { part?: StarPart; text: string } {
  const [, name, rest] = /^\s*(situation|task|action|result)s?\s*:\s*(?!```)(\S(?:[\s\S]*\S)?)/i.exec(text) ?? [];
  return name ? { part: name.toLowerCase() as StarPart, text: rest[0].toUpperCase() + rest.slice(1) } : { text };
}
