/**
 * The live voice interviewer's logic, apart from the SDK and React:
 * - the session config the browser applies (exactly what the server opens the call with),
 * - the messages the app sends the agent and the tool results it returns,
 * - a log that ties each spoken line to the question it belongs to.
 *
 * The interviewer's system prompt lives on the server
 * (`backend/app/prompts/voice_interviewer.md`). It names the tools below and the
 * `[Interview app]` messages, so keep the two in step.
 */

import type { RealtimeSessionConfig } from "@openai/agents/realtime";

import type { BankQuestion } from "../bank";
import type { BoardKind, RealtimeSessionPayload, TurnIn } from "./api";
import { plainText } from "./call";

// ---------------------------------------------------------------------------
// Session config

/**
 * The SDK session config for the payload the server opens the call with.
 * The SDK fills any field left out with its own default (another voice, another
 * transcriber), so every field the server set is carried over.
 */
export function sessionConfig(payload: RealtimeSessionPayload) {
  const input = payload.audio?.input;
  const turn = input?.turn_detection;
  return {
    model: payload.model,
    instructions: payload.instructions,
    outputModalities: payload.output_modalities ?? ["audio"],
    audio: {
      input: {
        ...(input?.transcription !== undefined ? { transcription: input.transcription } : {}),
        ...(input?.noise_reduction !== undefined ? { noiseReduction: input.noise_reduction } : {}),
        ...(turn !== undefined
          ? {
              turnDetection:
                turn === null
                  ? null
                  : {
                      type: turn.type,
                      eagerness: turn.eagerness,
                      createResponse: turn.create_response,
                      interruptResponse: turn.interrupt_response,
                      silenceDurationMs: turn.silence_duration_ms,
                      prefixPaddingMs: turn.prefix_padding_ms,
                      threshold: turn.threshold,
                      idleTimeoutMs: turn.idle_timeout_ms,
                    },
            }
          : {}),
      },
      output: { voice: payload.audio?.output?.voice, speed: payload.audio?.output?.speed },
    },
    ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
  } satisfies Partial<RealtimeSessionConfig>;
}

// ---------------------------------------------------------------------------
// What the app tells the agent

export const TOOL_NAMES = {
  next: "next_question",
  end: "end_interview",
  explaining: "explaining_answer",
  point: "show_point",
  goTo: "go_to_question",
} as const;

export const NEXT_QUESTION_TOOL = {
  name: TOOL_NAMES.next,
  description:
    "Move to the next interview question. Call it only when the candidate asks to move on, or " +
    "agrees to when you offer; never just because an answer is finished. Reason: answered if they " +
    "tried the current question, skipped if they didn't. Returns the next question to read word " +
    "for word, or says the interview is over.",
};

export const END_INTERVIEW_TOOL = {
  name: TOOL_NAMES.end,
  description:
    "End the interview early. Use only after the candidate has confirmed they want to stop. " +
    "Do not use it after the last question.",
};

export const EXPLAINING_ANSWER_TOOL = {
  name: TOOL_NAMES.explaining,
  description:
    "Record that you are about to explain the answer to the current question. Call it first, " +
    "before you say any of the explanation, then explain. Never call it for a hint, a nudge, a " +
    "follow-up question or a clarification: those are not explanations.",
};

export const SHOW_POINT_TOOL = {
  name: TOOL_NAMES.point,
  description:
    "Write one short bullet on the board beside the question, before you say it: a hint (kind " +
    "hint) or one step of an explanation (kind point). text: 12 words at most, maths as LaTeX " +
    "between dollar signs. Then say that same point in one sentence.",
};

export const GO_TO_QUESTION_TOOL = {
  name: TOOL_NAMES.goTo,
  description:
    "Go to a question of this interview by its number, forward or back. Call it only when the candidate names " +
    "a question or asks to go back (the question before the current one). Returns that question to read, or " +
    "says that nothing changed.",
};

/** What the tools that move the screen say of the turn they answer. */
export const ONLY_ASKED =
  "True only if the candidate's last turn did nothing but ask for a question or to move on ('go back', 'question 2 " +
  "instead', 'next one, please'). False if any part of it answers or discusses the current question: it is kept as " +
  "their answer. If unsure, false.";

/** The longest text a point may have: far more than the 12 words asked for, LaTeX included. */
const MAX_POINT_CHARS = 240;

export type MoveReason = "answered" | "skipped";

/**
 * Question text as the agent reads it, in «» quotes, LaTeX kept. Bank prompts
 * and titles are plain text (a database test pins this; only brain-teaser
 * solutions are HTML), so `<` and `>` are maths and stay as written.
 */
export function spokenQuestion(question: BankQuestion): string {
  const raw =
    question.title && question.source === "brainteaser" ? `${question.title}. ${question.prompt}` : question.prompt;
  const text = raw.replace(/«/g, '"').replace(/»/g, '"').replace(/\s+/g, " ").trim();
  return `«${text}»`;
}

const APP = "[Interview app]";
const of = (index: number, count: number) => `question ${index + 1} of ${count}`;

export const appMessages = {
  /** Sent once the call is connected; the agent opens (its prompt says how) and asks question 1. */
  ready: (question: BankQuestion, count: number) =>
    `${APP} The candidate is connected and ready. Open the session as in step 1, then read ${of(0, count)} as written: ${spokenQuestion(question)}`,
  /** The candidate pressed Skip. */
  skipped: (from: number, to: number, question: BankQuestion, count: number) =>
    `${APP} The candidate skipped question ${from + 1} using the on-screen button. Don't comment on it. Read ${of(to, count)} now, as written: ${spokenQuestion(question)}`,
  /** The candidate skipped the last open question: the interview is over. */
  skippedLast: (from: number) =>
    `${APP} The candidate skipped question ${from + 1}, the last one. The interview is over: close it now as in step 5, and do not ask anything else.`,
  /** The candidate picked a question in the list. */
  jumped: (to: number, question: BankQuestion, count: number, answered: boolean) =>
    `${APP} The candidate picked ${of(to, count)} on screen${answered ? " to answer it again (their earlier answer stands unless they give a new one)" : ""}. Acknowledge the move in a few words, then read it as written: ${spokenQuestion(question)}`,
  /** The call reconnected (the page was hidden and shown again) mid-interview. */
  resumed: (index: number, question: BankQuestion, count: number) =>
    `${APP} The call reconnected. Briefly say you're back, then read ${of(index, count)} again, as written: ${spokenQuestion(question)}`,
  /** The candidate spoke during the wrap-up and has had their answer: close now. */
  wrapUp: () =>
    `${APP} The interview is over. Close it now as in step 5, in one or two sentences, and do not ask anything else.`,
  /** The candidate pressed "Show hint". */
  hint: (index: number, count: number) =>
    `${APP} The candidate wants a hint on ${of(index, count)}. Give one now: put it on the board with show_point, then say it in one sentence.`,
  /** The candidate pressed "Ask again". */
  repeat: (index: number, question: BankQuestion, count: number) =>
    `${APP} The candidate asked to hear the question again. Read ${of(index, count)} again, word for word: ${spokenQuestion(question)}`,
};

/** What `next_question` returns to the agent. */
export const toolResults = {
  next: (index: number, question: BankQuestion, count: number) =>
    `Now on ${of(index, count)}${index === count - 1 ? " (the last one)" : ""}. Read it as written: ${spokenQuestion(question)}`,
  /** The candidate asked for this question by voice. */
  wentTo: (index: number, question: BankQuestion, count: number, answered: boolean) =>
    `Now on ${of(index, count)}${answered ? ", which they have answered already (that answer stands unless they give a new one)" : ""}. Read it as written: ${spokenQuestion(question)}`,
  noSuchQuestion: (index: number, count: number) =>
    `Nothing changed: there is no such question. This interview has questions 1 to ${count}. Say so in one sentence and stay on ${of(index, count)}.`,
  alreadyThere: (index: number, count: number) =>
    `Nothing changed: ${of(index, count)} is the current one. Say so in a few words and carry on with it.`,
  over: () =>
    "That was the last question. The interview is over: close it now as in step 5 (thank the candidate, say their feedback is being prepared) and do not ask anything else.",
  ended: () =>
    "The interview has ended at the candidate's request. Close it now as in step 5 and do not ask anything else.",
  explaining: () => "Recorded. Now explain the answer as in step 3, without mentioning this.",
  notRecorded: () =>
    "Not recorded: the app couldn't save it. Don't explain yet. Say you need a moment, then call explaining_answer again.",
  cannotExplain: () =>
    "Not recorded: the app can't save it, so don't explain this answer in the interview. Tell the candidate you can't go through it now, and offer a hint or the next question.",
  shown: () => "On the board. Now say that same point in one sentence.",
  badPoint: () => "Not on the board: write one short bullet, 12 words at most, then call show_point again.",
  /** Each point goes up as it is said, so a reply puts up one. */
  onePoint: () =>
    "Not on the board: one point at a time. Say the one you just put up first, then call show_point for the next.",
  /** A behavioural question's points go under the parts of its answer. */
  noStarPart: () =>
    'Not on the board: start the text with the part of the answer it belongs to ("Situation:", "Task:", "Action:" or "Result:"), then call show_point again.',
  /** Only what is recorded as an explanation may give the answer away. */
  notExplaining: () =>
    "Not on the board: a key point is part of an explanation. Call explaining_answer first, then show it again.",
  /** A tool call from a reply that began before the candidate moved on screen. */
  stale: (index: number, question: BankQuestion, count: number) =>
    `Ignored: the candidate has since used the on-screen controls (now on ${of(index, count)}). Nothing changed. Carry on with ${of(index, count)}: ${spokenQuestion(question)}`,
};

// ---------------------------------------------------------------------------
// Who said what, for which question

/** The parts of the SDK's history items this app reads. */
export interface HistoryItem {
  itemId: string;
  type: string;
  role?: "system" | "user" | "assistant";
  status?: "in_progress" | "completed" | "incomplete";
  content?: { type: string; text?: string; transcript?: string | null }[];
}

interface Line {
  key: string;
  seq: number;
  question: number;
  /** The attempt (one visit to the question) the line belongs to. */
  attempt: string;
  speaker: "interviewer" | "candidate";
  text: string;
  pending: boolean;
  /** What has been transcribed so far of a turn still pending. */
  interim: string;
  /** A typed answer: when it was sent (performance.now()). */
  sentAt?: number;
  /**
   * Where the turn may belong, while nothing settles it (`reserveUnplaced`):
   * the candidate picks one. Until then it is in no question's answer and
   * isn't saved. Empty: the candidate left it out (`leaveOut`), for good.
   */
  choices?: TurnChoice[];
  /** The app's marker that opened its attempt (the question put on screen). */
  marker?: boolean;
  /** The app's record that the interviewer started explaining the answer. */
  explained?: boolean;
  /** What the interviewer put on the board (it says the same in a line of its own). */
  board?: BoardKind;
}

/** A hint or key point on a question's board. */
export interface BoardPoint {
  key: string;
  kind: BoardKind;
  text: string;
}

const isBoardKind = (kind: TurnIn["kind"]): kind is BoardKind => kind === "hint" || kind === "point";

/** A question's board from a saved transcript: every visit's points, in the order they were put up, each once. */
export function boardFromTurns(turns: TurnIn[], questionId: string): BoardPoint[] {
  const points = new Map<string, BoardPoint>();
  for (const { kind, question_id, content } of turns) {
    if (question_id !== questionId || !isBoardKind(kind)) continue;
    const key = `${kind}:${content}`;
    if (!points.has(key)) points.set(key, { key, kind, text: content });
  }
  return [...points.values()];
}

/** A place an unplaced turn may go: a visit to a question (its attempt), and the turn's position there. */
export interface TurnChoice {
  question: number;
  attempt: string;
  seq: number;
}

/** A turn waiting for the candidate to say which question it answered. */
export interface UnplacedTurn {
  key: string;
  text: string;
  /** One per visit it may belong to, in order; a question shown twice is labelled by visit. */
  choices: { question: number; label: string }[];
}

function readItem(item: HistoryItem): { speaker: Line["speaker"]; text: string; pending: boolean } | null {
  if (item.type !== "message" || (item.role !== "user" && item.role !== "assistant")) return null;
  const parts = item.content ?? [];
  const text = parts
    .map((c) => (c.type === "input_audio" || c.type === "output_audio" ? (c.transcript ?? "") : (c.text ?? "")))
    .join(" ")
    .trim();
  if (item.role === "user") {
    // A spoken turn is pending until its (asynchronous) transcript arrives.
    const waiting = parts.some(
      (c) => c.type === "input_audio" && (c.transcript === null || c.transcript === undefined),
    );
    return { speaker: "candidate", text, pending: waiting };
  }
  return { speaker: "interviewer", text, pending: item.status === "in_progress" };
}

/**
 * Whether a saved turn is its question's marker: its kind says so. One saved
 * before turns had a kind is recognised by its text (`texts`: `markerTexts`).
 */
function isMarker(turn: TurnIn, texts?: Set<string>): boolean {
  if (turn.speaker !== "interviewer") return false;
  return turn.kind ? turn.kind === "marker" : !!texts?.has(turn.content);
}

/** A visit to a question: an attempt id reused on another question is another visit there. */
const visitOf = ({ question, attempt }: Pick<Line, "question" | "attempt">) => `${question}:${attempt}`;

/** What the app records when the interviewer starts explaining an answer. */
const EXPLAINED_TEXT = "The interviewer started explaining the answer.";

/** One turn or line, as `ownWords` reads it. `at`: when it began, if known. */
interface Said {
  candidate: boolean;
  explained: boolean;
  /** The visit it belongs to: its question and attempt. */
  visit: string;
  at?: number | null;
}

/**
 * The transcript without what the candidate said on a visit once the app recorded
 * that the interviewer started explaining: it is no answer, as the backend reads
 * it (`_own_words`). When each began decides, if both say, as a turn may be saved late.
 */
function ownWords<T>(turns: T[], read: (turn: T) => Said): T[] {
  const starts = new Map<string, { i: number; at?: number | null }[]>();
  const said = turns.map(read);
  said.forEach(({ explained, visit, at }, i) => {
    if (explained) starts.set(visit, [...(starts.get(visit) ?? []), { i, at }]);
  });
  return turns.filter((_, i) => {
    const { candidate, visit, at } = said[i];
    if (!candidate) return true;
    return (starts.get(visit) ?? []).every((start) => (at != null && start.at != null ? at < start.at : i < start.i));
  });
}

/** The question as the app records it when it puts the question on screen. */
export function askedText(question: BankQuestion): string {
  return plainText(question.title ? `${question.title}. ${question.prompt}` : question.prompt);
}

/**
 * Every text a saved marker for `question` may have: the current one, and the
 * one the earlier read-aloud call saved, which read the prompt as HTML (tags
 * dropped, `&amp;` `&lt;` `&gt;` `&nbsp;` decoded) before the same maths rules.
 */
export function markerTexts(question: BankQuestion): Set<string> {
  const source = question.title ? `${question.title}. ${question.prompt}` : question.prompt;
  const legacy = plainText(
    source
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">"),
  );
  return new Set([plainText(source), legacy]);
}

/**
 * Ties every spoken line to the question on screen when the line *began*.
 * Transcripts arrive late (the interviewer may already have moved on when the
 * candidate's last sentence is transcribed), so a line keeps the question it
 * was first seen under, and is saved once it is complete.
 */
/** "Question 2", or "Question 1 (visit 2)" when the question is among the choices more than once. */
function labelled(choices: TurnChoice[]): { question: number; label: string }[] {
  const seen = new Map<number, number>();
  return choices.map(({ question }) => {
    const visit = (seen.get(question) ?? 0) + 1;
    seen.set(question, visit);
    const repeated = choices.filter((c) => c.question === question).length > 1;
    return { question, label: repeated ? `Question ${question + 1} (visit ${visit})` : `Question ${question + 1}` };
  });
}

/** The prefix of an attempt restored from rows saved with no attempt id. */
const LEGACY_ATTEMPT = "legacy:";

const NUMBER = "(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth)";
/** "Question 2", "question number two", "back two questions": a number here names a question, and isn't an answer. */
const NAMED = new RegExp(`\\b(?:question (?:number )?${NUMBER}|back ${NUMBER} questions?)\\b`, "g");
/** What is said around a request to move. Any other word may be part of an answer, so the turn is kept. */
const MOVE_WORDS = new Set(
  (
    "named question next previous last earlier other one back again instead first " +
    "straight directly go going move jump return skip switch take bring get do try " +
    "ok okay um uh so sorry please now actually well alright then just quickly maybe thanks thank " +
    "can could may would should will want wanna like let let's lets we i you me us i'd we'd " +
    "to the a that this it on for and if"
  ).split(" "),
);
// Only what can't be an answer: "I'd skip it" or "I'd go back to the first one" may be one.
const MOVE =
  /\b(?:(?:go|going|move|jump|return|switch|take (?:me|us)|bring (?:me|us)|get) (?:.* )?(?:named|question)|(?:next|previous|last|earlier) question)\b|^(?:.* )?(?:do|try) (?:.* )?named\b|^named\b|^(?!.*\b(?:i'd|would|should)\b).*\b(?:go|take (?:me|us)) back(?: (?:again|now|please|then|thanks|thank you))*$/;

/**
 * Whether these words plainly do nothing but ask to go to another question ("go
 * back", "can we do question two instead?"). The interviewer says so itself; this
 * is only for when a click stopped it before it could.
 */
export function asksToMove(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(NAMED, "named");
  return MOVE.test(words) && words.split(" ").every((word) => MOVE_WORDS.has(word));
}

export class TranscriptLog {
  private lines = new Map<string, Line>();
  private seq = 0;
  private inserted = 0;
  // Each question's current attempt: a new one each time the question is put on screen.
  private attempts = new Map<number, string>();
  // The attempt each attempt replaced (as its question's current one), if any.
  private replaced = new Map<string, string | undefined>();
  // Attempts whose question may never reach the screen: their markers aren't saved yet.
  private provisional = new Set<string>();
  // Typed answers the server hasn't echoed yet: saved once it has. The channel
  // is ordered, so speech the server detected before it had the typed answer
  // is reported first, and placed before it (`typedAfter`).
  private unechoed = new Set<string>();
  // When each of the candidate's turns (and each explanation) began, on the browser's clock
  // (`performance.now()`): saved with it (`began_at`), so an attempt reads back in
  // that order however late a turn's start is reported.
  private beganAt = new Map<string, number>();
  // The latest each of those turns can have begun, where that isn't exact.
  private beganBy = new Map<string, number>();
  // The visits (`visitOf`) the interviewer explained the answer on, with the record's key.
  private explanations = new Map<string, string>();
  private saved = new Set<string>();
  // Attempts `restore` carried on from a legacy one, nothing new said in them
  // yet, by question: their copied lines (and marker) are saved only once a
  // candidate turn joins, or the question is put on screen again (before the
  // newer marker, so a late turn of it still joins it).
  private carried = new Map<string, number>();
  private failed = new Set<string>();
  // Turns the candidate left before it was known what they were, their words still to come.
  private undecided = new Set<string>();
  private listeners = new Set<() => void>();

  /**
   * Records the official question text when a question is put on screen: a new
   * attempt at it. Returns the attempt's id; the question's lines from now on belong to it.
   */
  asked(index: number, question: BankQuestion, { provisional = false }: { provisional?: boolean } = {}): string {
    const attempt = crypto.randomUUID();
    this.replaced.set(attempt, this.attempts.get(index));
    this.attempts.set(index, attempt);
    if (provisional) this.provisional.add(attempt);
    const key = `asked:${index}:${this.seq}`;
    const text = askedText(question);
    this.lines.set(key, {
      key,
      seq: this.seq++,
      question: index,
      attempt,
      speaker: "interviewer",
      text,
      pending: false,
      interim: "",
      marker: true,
    });
    this.notify();
    return attempt;
  }

  /**
   * The interviewer started explaining `index`'s answer, at `at` (`performance.now()`):
   * nothing the candidate says after it in this attempt is their answer. Once per attempt.
   */
  explained(index: number, at: number, attempt = this.attemptOf(index)): string | undefined {
    const visit = visitOf({ question: index, attempt });
    if (this.explanations.has(visit)) return;
    const key = `explained:${this.seq}`;
    this.explanations.set(visit, key);
    this.lines.set(key, {
      key,
      seq: this.seq++,
      question: index,
      attempt,
      speaker: "interviewer",
      text: EXPLAINED_TEXT,
      pending: false,
      interim: "",
      explained: true,
    });
    this.began(key, at);
    this.notify();
    return key;
  }

  /** Whether the interviewer has started explaining `index`'s answer on the current visit (and it is recorded). */
  isExplained(index: number): boolean {
    return this.explanations.has(visitOf({ question: index, attempt: this.attemptOf(index) }));
  }

  /** The interviewer puts a hint or key point on `index`'s board. False if it isn't one short bullet. */
  putUp(index: number, kind: BoardKind, content: string): boolean {
    const text = content.replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX_POINT_CHARS) return false;
    if (this.board(index).some((p) => p.kind === kind && p.text === text)) return true; // there already
    const key = `board:${this.seq}`;
    this.lines.set(key, {
      key,
      seq: this.seq++,
      question: index,
      attempt: this.attemptOf(index),
      speaker: "interviewer",
      text,
      pending: false,
      interim: "",
      board: kind,
    });
    this.notify();
    return true;
  }

  /** What is on a question's board, from every visit to it, oldest first. */
  board(index: number): BoardPoint[] {
    return this.ordered().flatMap(({ question, board, key, text }) =>
      board && question === index ? [{ key, kind: board, text }] : [],
    );
  }

  /**
   * Seeds the log with what an interview already saved (it is reloaded
   * mid-interview): those lines are shown and count as said, are never saved
   * again, and new lines of each question join its latest attempt (the one its
   * latest marker opened). Its answer is read as `answersFromTurns` reads it
   * (`answerText`). A question asked again from now on starts a fresh attempt, as usual.
   */
  restore(turns: TurnIn[], questions: BankQuestion[]) {
    const index = new Map(questions.map((q, i) => [q.id, i] as const));
    const asked = new Map(questions.map((q) => [q.id, markerTexts(q)] as const));
    const opened = new Map<number, string>();
    const answered = new Map<number, string>();
    let unnamed = 0;
    for (const t of inSpokenOrder(turns)) {
      const question = t.question_id ? index.get(t.question_id) : undefined;
      if (question === undefined) continue;
      // A blank answer row is no answer (as `answersFromTurns` reads it): it replaces nothing.
      if (t.speaker === "candidate" && !t.content.trim()) continue;
      let attempt: string;
      const marker = isMarker(t, asked.get(t.question_id!));
      if (marker) {
        attempt = t.attempt_id ?? `${LEGACY_ATTEMPT}${unnamed++}`;
        opened.set(question, attempt);
      } else {
        attempt = t.attempt_id ?? opened.get(question) ?? `${LEGACY_ATTEMPT}before:${question}`;
        if (t.speaker === "candidate") {
          answered.set(question, attempt);
          // Older rows with no attempt and no marker are whole answers, each replacing the last.
          if (attempt.startsWith(`${LEGACY_ATTEMPT}before:`)) {
            for (const [key, line] of this.lines) if (line.attempt === attempt) this.lines.delete(key);
          }
        }
      }
      const key = `restored:${this.seq}`;
      this.lines.set(key, {
        key,
        seq: this.seq++,
        question,
        attempt,
        speaker: t.speaker,
        text: t.content,
        pending: false,
        interim: "",
        ...(marker ? { marker } : {}),
        ...(t.kind === "explained" ? { explained: true } : {}),
        ...(isBoardKind(t.kind) ? { board: t.kind } : {}),
      });
      if (t.kind === "explained") this.explanations.set(visitOf({ question, attempt }), key);
      if (t.began_at != null) this.began(key, t.began_at - performance.timeOrigin);
      this.saved.add(key);
    }
    for (const [question, attempt] of new Map([...answered, ...opened])) this.attempts.set(question, attempt); // a marker wins
    // An attempt saved with no attempt id can't safely be added to: turns saved
    // without an id belong to whichever marker precedes them, so one reported
    // late, after a revisit's marker, would join the newer answer; and rows with
    // no marker at all each read as a whole answer. Carried on, it moves to a
    // fresh attempt with a real id and its own marker, its words saved again
    // under it before any new ones. Nothing new said in it, nothing is saved:
    // the legacy rows already read as that answer.
    for (const [question, attempt] of [...this.attempts]) {
      if (!attempt.startsWith(LEGACY_ATTEMPT)) continue;
      const carried = this.ordered().filter((l) => l.attempt === attempt);
      for (const line of carried) {
        this.lines.delete(line.key);
        this.saved.delete(line.key);
      }
      const fresh = this.asked(question, questions[question]);
      this.carried.set(fresh, question);
      for (const line of carried) {
        if (line.marker) continue; // its old marker
        const key = `carried:${this.seq}`;
        this.lines.set(key, { ...line, key, seq: this.seq++, attempt: fresh });
      }
    }
    this.notify();
  }

  /**
   * The candidate's turn `itemId`, or the record of an explanation, began at `at`
   * (`performance.now()`), or as late as `by`.
   */
  began(itemId: string, at: number, by = at) {
    this.beganAt.set(itemId, at);
    this.beganBy.set(itemId, by);
  }

  /**
   * When a line began. A turn that may have begun before the interviewer started
   * explaining or after it counts as after: the interviewer replies to a turn that
   * has ended, so one reported around then is most likely a reaction to it.
   */
  private beganOf(line: Line): number | undefined {
    const at = this.beganAt.get(line.key);
    if (at === undefined || line.explained) return at;
    const record = this.explanations.get(visitOf(line));
    const start = record && this.beganAt.get(record);
    return typeof start === "number" && at < start && this.beganBy.get(line.key)! >= start ? start : at;
  }

  /** Whether the question has an attempt under way (asked, or restored). */
  hasAttempt(index: number): boolean {
    return this.attempts.has(index);
  }

  /** A provisional attempt's question reached the screen: its marker may be saved. */
  confirm(attempt: string) {
    if (this.provisional.delete(attempt)) this.notify();
  }

  /**
   * A provisional attempt's question never reached the screen (passed over by
   * a move rendered with it): its marker goes, and the attempt it replaced is
   * its question's current one again, so an answer given before stands.
   * Lines filed under it are the caller's to move (`refile`).
   */
  retract(attempt: string) {
    if (!this.provisional.delete(attempt)) return;
    for (const [key, line] of this.lines) {
      if ((key.startsWith("asked:") || line.explained) && line.attempt === attempt) {
        this.lines.delete(key);
        this.explanations.delete(visitOf(line));
      }
    }
    for (const [index, current] of this.attempts) {
      if (current !== attempt) continue;
      const before = this.replaced.get(attempt);
      if (before) this.attempts.set(index, before);
      else this.attempts.delete(index);
    }
    this.notify();
  }

  /**
   * Moves an attempt's unsaved interviewer lines (not its marker) to another
   * question's attempt, at `seq`: replies filed under a visit that was passed
   * over before it appeared go to the visit on screen when they were spoken.
   */
  moveReplies(from: string, to: TurnChoice) {
    for (const line of this.ordered()) {
      if (line.attempt !== from || line.speaker !== "interviewer" || line.choices || this.saved.has(line.key)) continue;
      if (line.key.startsWith("asked:")) continue;
      this.lines.set(line.key, { ...line, question: to.question, attempt: to.attempt, seq: to.seq });
    }
    this.notify();
  }

  /**
   * Moves a turn not yet placed by the candidate to where it now belongs: one
   * choice files it there, more leave it to the candidate (`place`).
   */
  refile(itemId: string, choices: TurnChoice[]) {
    const line = this.lines.get(itemId);
    const [first] = choices;
    if (!line || !first || this.saved.has(itemId) || (line.choices && !line.choices.length)) return;
    this.lines.set(itemId, {
      ...line,
      question: first.question,
      attempt: first.attempt,
      seq: first.seq,
      choices: choices.length > 1 ? choices : undefined,
    });
    this.notify();
  }

  /** The question's current attempt (one is started if it hasn't been asked yet). */
  attemptOf(index: number): string {
    let attempt = this.attempts.get(index);
    if (!attempt) {
      attempt = crypto.randomUUID();
      this.attempts.set(index, attempt);
    }
    return attempt;
  }

  /**
   * The candidate started speaking: files the turn under `current` now, before
   * its history item or transcript exists, and keeps it pending until the
   * transcript lands (or `drop`). With `before` and `attempt`, the turn belongs
   * to an earlier attempt: it keeps that attempt (saved with it, it reads back
   * with it) and is shown just before the line at `before` (the next attempt's marker).
   */
  reserve(itemId: string, current: number, before?: number, attempt?: string, speaker: Line["speaker"] = "candidate") {
    if (this.lines.has(itemId)) return;
    this.lines.set(itemId, {
      key: itemId,
      seq: this.slot(before),
      question: current,
      attempt: attempt ?? this.attemptOf(current),
      speaker,
      text: "",
      pending: true,
      interim: "",
    });
    this.notify();
  }

  /**
   * The candidate sent a typed answer: it is theirs on `question` (its current
   * attempt) from now, whenever the server's copy of it shows up in the history.
   */
  typed(itemId: string, question: number, text: string, sentAt?: number) {
    if (this.lines.has(itemId)) return;
    if (sentAt !== undefined) this.began(itemId, sentAt);
    this.lines.set(itemId, {
      key: itemId,
      seq: this.seq++,
      question,
      attempt: this.attemptOf(question),
      speaker: "candidate",
      text,
      pending: false,
      interim: "",
      sentAt,
    });
    this.unechoed.add(itemId);
    this.notify();
  }

  /**
   * The position of the first typed answer in `attempt` that was sent after
   * `t`: a spoken turn that began at `t` goes before it (its start is reported
   * late, after the typed answer was filed, or even saved: it reads back in
   * the same order, by `began_at`).
   */
  typedAfter(attempt: string, t: number): number | undefined {
    const later = this.ordered().find((l) => l.attempt === attempt && l.sentAt !== undefined && l.sentAt > t);
    return later?.seq;
  }

  /**
   * A position for a line: now, or just before the line at `before` (a
   * `mark()`), after any placed there earlier.
   */
  slot(before?: number): number {
    return before === undefined ? this.seq++ : before - 0.5 + ++this.inserted * 1e-6;
  }

  /**
   * The candidate started speaking, but nothing settles which visit the turn
   * began in: it is filed under none of `choices` until the candidate picks
   * one (`place`). It waits for its transcript like any turn.
   */
  reserveUnplaced(itemId: string, choices: TurnChoice[], speaker: Line["speaker"] = "candidate") {
    if (this.lines.has(itemId)) return;
    const [first] = choices;
    this.lines.set(itemId, {
      key: itemId,
      seq: first.seq,
      question: first.question,
      attempt: first.attempt,
      speaker,
      text: "",
      pending: true,
      interim: "",
      choices,
    });
    this.notify();
  }

  /**
   * Files a line held among choices (`reserveUnplaced`), or one not seen yet,
   * under `question` as `reserve` would. A held line takes the place it kept
   * for that question's attempt, so lines said after it stay after it. A line
   * already filed stays where it is.
   */
  file(itemId: string, question: number, before?: number, attempt?: string, speaker: Line["speaker"] = "interviewer") {
    const line = this.lines.get(itemId);
    if (!line) return this.reserve(itemId, question, before, attempt, speaker);
    if (!line.choices) return;
    const filedAttempt = attempt ?? this.attemptOf(question);
    const kept = line.choices.find((c) => c.question === question && c.attempt === filedAttempt);
    this.lines.set(itemId, {
      ...line,
      question,
      attempt: filedAttempt,
      seq: kept ? kept.seq : this.slot(before),
      choices: undefined,
    });
    this.notify();
  }

  /**
   * Whether a turn still waits for the candidate to place it: it is unplaced and
   * has words, or may yet (its transcript is still to come). A turn placed, left
   * out, or whose transcript failed with nothing heard never will be.
   */
  needsPlacing(itemId: string): boolean {
    const line = this.lines.get(itemId);
    return !!line?.choices?.length && line.speaker === "candidate" && (line.pending || !!line.text || !!line.interim);
  }

  /** The candidate's turns with words that wait for them to place them, oldest first. */
  unplaced(): UnplacedTurn[] {
    return this.ordered()
      .filter((l) => l.speaker === "candidate" && l.choices?.length && (l.text || l.interim))
      .map((l) => ({ key: l.key, text: l.text || l.interim, choices: labelled(l.choices!) }));
  }

  /** The candidate says which visit (`choice`, an index into its choices) an unplaced turn answered: it joins that attempt. */
  place(itemId: string, choice: number) {
    const line = this.lines.get(itemId);
    const chosen = line?.choices?.[choice];
    if (!line || !chosen) return;
    this.lines.set(itemId, {
      ...line,
      question: chosen.question,
      attempt: chosen.attempt,
      seq: chosen.seq,
      choices: undefined,
    });
    this.notify();
  }

  /**
   * Leaves a turn out: one the candidate places under no question, or one that
   * only asked for another question. It isn't saved or scored, and no longer
   * holds up the end of the call.
   */
  leaveOut(itemId: string) {
    const line = this.lines.get(itemId);
    if (!line || this.saved.has(itemId)) return;
    this.lines.set(itemId, { ...line, choices: [] });
    this.notify();
  }

  /**
   * The candidate leaves the question on screen before the interviewer said
   * whether this turn answers it: its words decide, once they are in.
   */
  leftUndecided(itemId: string) {
    this.undecided.add(itemId);
    this.decide();
  }

  private decide() {
    for (const itemId of this.undecided) {
      const line = this.lines.get(itemId);
      if (line?.pending) continue;
      this.undecided.delete(itemId);
      if (line && asksToMove(line.text)) this.leaveOut(itemId);
    }
  }

  /** Resolves once no turn with words waits to be placed. */
  placed(): Promise<void> {
    if (!this.unplaced().length) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (this.unplaced().length) return;
        this.listeners.delete(check);
        resolve();
      };
      this.listeners.add(check);
    });
  }

  /**
   * The turn's transcript so far. It stays with the question the turn began
   * under, even if the screen has moved on since.
   */
  interim(itemId: string, text: string, current: number) {
    this.reserve(itemId, current);
    const line = this.lines.get(itemId)!;
    if (!line.pending) return;
    this.lines.set(itemId, { ...line, interim: text });
    this.notify();
  }

  /** The turn's transcript failed: stop waiting for it. What was heard of it is kept. */
  drop(itemId: string) {
    this.failed.add(itemId);
    const line = this.lines.get(itemId);
    // An unplaced turn with nothing heard has nothing to place: it holds no save back.
    const text = line ? line.text || line.interim : "";
    if (line)
      this.lines.set(itemId, {
        ...line,
        pending: false,
        text,
        interim: "",
        ...(!text && line.choices ? { choices: [] } : {}),
      });
    this.notify();
  }

  /**
   * The line is gone (the call dropped or ended): what was heard of each turn
   * still being transcribed becomes its final text, under the question and
   * attempt it began in. Turns with nothing heard stay pending.
   */
  keepInterim() {
    for (const line of this.lines.values()) {
      // Either speaker: an interviewer line cut off mid-reply keeps the words it got to.
      if (!line.pending || !(line.text || line.interim)) continue;
      this.failed.add(line.key);
      this.lines.set(line.key, { ...line, pending: false, text: line.text || line.interim, interim: "" });
    }
    this.notify();
  }

  /**
   * The connection closed under its turns (the screen was hidden, or the call
   * will reconnect): no transcript comes for them now. What was heard of each
   * becomes its final text, under the question and attempt it began in; a turn
   * with nothing heard is let go (it holds no save back, and asks nothing).
   */
  connectionClosed() {
    // No echo will come: typed answers are saved as they are.
    this.unechoed.clear();
    for (const line of this.lines.values()) {
      if (!line.pending) continue;
      const text = line.text || line.interim;
      this.failed.add(line.key);
      this.lines.set(line.key, {
        ...line,
        pending: false,
        text,
        interim: "",
        ...(!text && line.choices ? { choices: [] } : {}),
      });
    }
    this.notify();
  }

  /** Reads the SDK's latest history; new lines belong to `current` (its current attempt). */
  observe(history: HistoryItem[], current: number) {
    for (const item of history) {
      const read = readItem(item);
      if (!read) continue;
      const known = this.lines.get(item.itemId);
      this.unechoed.delete(item.itemId);
      const failed = this.failed.has(item.itemId);
      const pending = read.pending && !failed;
      this.lines.set(item.itemId, {
        key: item.itemId,
        seq: known?.seq ?? this.seq++,
        question: known?.question ?? current,
        attempt: known?.attempt ?? this.attemptOf(current),
        ...read,
        // A failed transcript keeps what was heard of it, and so does a blank
        // one for the candidate: the words shown as they were heard stand.
        text:
          read.text ||
          (failed
            ? (known?.text ?? "")
            : read.speaker === "candidate" && !pending
              ? known?.interim || known?.text || ""
              : ""),
        pending,
        interim: pending ? (known?.interim ?? "") : "",
        choices: known?.choices,
        sentAt: known?.sentAt,
      });
    }
    this.decide();
    this.notify();
  }

  /** Whether the candidate said anything, in any attempt at any question. */
  spoke(): boolean {
    // A turn the candidate left out isn't saved, so it doesn't count.
    return [...this.lines.values()].some(
      (line) => line.speaker === "candidate" && !!line.text && line.choices?.length !== 0,
    );
  }

  /**
   * The candidate's words for one question in its current attempt, oldest first,
   * up to where the interviewer explained the answer.
   */
  candidateText(index: number): string {
    return this.own(this.current(index))
      .filter((line) => line.speaker === "candidate" && line.text)
      .map((line) => line.text)
      .join(" ");
  }

  /**
   * A question's answer: the candidate's words in its latest attempt that has
   * any, as `answersFromTurns` reads a saved transcript. A visit with nothing
   * said keeps the answer before it; a new answer replaces it.
   */
  answerText(index: number): string {
    const lines = this.own(this.ordered().filter((line) => line.question === index && !line.choices));
    const words = new Map<string, string[]>();
    const markedAt = new Map<string, number>();
    const answeredAt = new Map<string, number>();
    for (const line of lines) {
      if (line.marker) markedAt.set(line.attempt, line.seq);
      else if (line.speaker === "candidate" && line.text.trim()) {
        words.set(line.attempt, [...(words.get(line.attempt) ?? []), line.text]);
        answeredAt.set(line.attempt, line.seq);
      }
    }
    const best = currentAttempt([...words.keys()], markedAt, answeredAt);
    return best === undefined ? "" : words.get(best)!.join(" ");
  }

  /** Whether an earlier visit to the question (not its current attempt) has the candidate's words. */
  answeredBefore(index: number): boolean {
    const attempt = this.attempts.get(index);
    return this.own(this.ordered()).some(
      (line) =>
        line.question === index &&
        line.attempt !== attempt &&
        !line.choices &&
        line.speaker === "candidate" &&
        !!line.text.trim(),
    );
  }

  /** What is being transcribed right now for one question in its current attempt (not yet final). */
  interimText(index: number): string {
    return this.current(index)
      .filter((line) => line.pending && line.interim)
      .map((line) => line.interim)
      .join(" ");
  }

  /** A marker for `spokeSince`. */
  mark(): number {
    return this.seq;
  }

  /** Whether the interviewer has finished a line that began after `mark`. */
  spokeSince(mark: number): boolean {
    return this.ordered().some(
      (l) =>
        l.seq >= mark &&
        l.speaker === "interviewer" &&
        !l.key.startsWith("asked:") &&
        !l.explained &&
        !l.board &&
        !l.pending &&
        l.text,
    );
  }

  /** Whether these lines (by item id) have all come in complete, with some words. Lines not seen yet aren't in. */
  linesIn(itemIds: string[]): boolean {
    const lines = itemIds.map((id) => this.lines.get(id));
    return lines.length > 0 && lines.every((l) => l && !l.pending) && lines.some((l) => l?.text);
  }

  /**
   * Whether a question's lines (or, without `index`, any line, unplaced turns
   * included) still await a transcript.
   */
  hasPending(index?: number): boolean {
    return this.ordered().some((l) => (index === undefined || (l.question === index && !l.choices)) && l.pending);
  }

  /** Waits until a question's lines (or, without `index`, all lines) are complete, or the timeout passes. */
  settled(index?: number, timeoutMs = 4000): Promise<void> {
    if (!this.hasPending(index)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(check);
        resolve();
      };
      const check = () => {
        if (!this.hasPending(index)) done();
      };
      const timer = setTimeout(done, timeoutMs);
      this.listeners.add(check);
    });
  }

  /**
   * The complete lines not yet saved, as turns (each with its attempt), and
   * marks them saved. Pass `question` to take one question's lines; omit it to
   * take everything left. Each question's lines are taken in the order they
   * began, and not past one that still awaits its transcript, so a saved
   * transcript reads in order; with `force` (the call is over) lines that will
   * never complete are skipped instead. A line's attempt, not its place, says
   * which answer it belongs to (`answersFromTurns`).
   */
  takeUnsaved(
    questions: BankQuestion[],
    question?: number,
    { force = false }: { force?: boolean } = {},
  ): { turns: TurnIn[]; keys: string[] } {
    const lines = this.ready(question, force);
    return { turns: lines.map((line) => this.take(line, questions)), keys: lines.map((line) => line.key) };
  }

  /**
   * What to save for an explanation of `index`'s answer starting at `at`: the
   * record, after its visit's marker if that isn't saved yet (a reload then
   * carries on with that visit). Null if the visit has a record. It counts only
   * once stored (`recorded`): until then nothing is explained.
   */
  explanation(index: number, at: number, questions: BankQuestion[]): { marker?: TurnIn; record: TurnIn } | null {
    const attempt = this.attemptOf(index);
    if (this.explanations.has(visitOf({ question: index, attempt }))) return null;
    const marker = this.ordered().find((l) => l.marker && l.attempt === attempt && !this.saved.has(l.key));
    return {
      ...(marker ? { marker: this.take(marker, questions) } : {}),
      record: {
        speaker: "interviewer",
        content: EXPLAINED_TEXT,
        question_id: questions[index]?.id ?? null,
        attempt_id: attempt,
        kind: "explained",
        began_at: Math.round(performance.timeOrigin + at),
      },
    };
  }

  /** The record of an explanation is stored: it counts from when it says it began. */
  recorded(index: number, record: TurnIn) {
    const key = this.explained(index, record.began_at! - performance.timeOrigin, record.attempt_id!);
    if (key) this.saved.add(key);
  }

  /** Whether the question on screen may still turn out not to be (`asked`, provisional). */
  isProvisional(index: number): boolean {
    return this.provisional.has(this.attemptOf(index));
  }

  /** A line as a turn to save; marks it saved. */
  private take(line: Line, questions: BankQuestion[]): TurnIn {
    this.saved.add(line.key);
    const began = this.beganOf(line);
    return {
      speaker: line.speaker,
      content: line.text,
      question_id: questions[line.question]?.id ?? null,
      attempt_id: line.attempt,
      // The interviewer may read the question out word for word: only its kind tells that from the marker.
      kind: line.marker ? "marker" : line.explained ? "explained" : (line.board ?? "line"),
      ...(began === undefined ? {} : { began_at: Math.round(performance.timeOrigin + began) }),
    };
  }

  /**
   * Whether `takeUnsaved`, with the same arguments, would save anything now.
   * Lines held back (behind a line awaiting its transcript, or a turn awaiting
   * its question) don't count: saving can't take them until that changes, so
   * a save that took nothing isn't tried again until it does.
   */
  hasUnsaved(question?: number, { force = false }: { force?: boolean } = {}): boolean {
    return this.ready(question, force).length > 0;
  }

  /**
   * The complete lines not yet saved that may be saved now, in order. Each
   * question's lines are taken in the order they began, and not past one that
   * still awaits its transcript; with `force` (the call is over) lines that
   * will never complete are skipped instead. What is on the board waits for
   * none: it is no part of the answer, and a reload must find it.
   */
  private ready(question: number | undefined, force: boolean): Line[] {
    const ready: Line[] = [];
    const blocked = new Set<number>();
    // A carried attempt's copies wait until a candidate turn of its own, with
    // words, is ready to join it (once joined, it stays so: its copies go
    // before that turn). The interviewer's lines (a greeting on reconnecting, a
    // reading filtered out) don't: they add nothing to the answer.
    for (const attempt of [...this.carried.keys()]) {
      const joined = [...this.lines.values()].some(
        (l) =>
          l.attempt === attempt &&
          l.speaker === "candidate" &&
          !l.key.startsWith("carried:") &&
          !l.pending &&
          !l.choices &&
          !!l.text.trim(),
      );
      // Put on screen again: its marker and copies go before the newer marker,
      // so a turn of it reported late joins it there and its answer reads in
      // order. Unsaved, the late turn would stand alone, under no marker.
      // Only a marker after its own counts: an earlier visit's isn't a revisit.
      const of = this.carried.get(attempt)!;
      const own = [...this.lines.values()].find((l) => l.marker && l.attempt === attempt)?.seq ?? -1;
      const revisited = [...this.lines.values()].some(
        (l) => l.marker && l.question === of && l.seq > own && !this.provisional.has(l.attempt),
      );
      if (joined || revisited) this.carried.delete(attempt);
    }
    for (const line of this.ordered()) {
      // Never joined by the end, a carried attempt's own interviewer lines are
      // saved without its copies and marker: they don't touch the answer.
      if (this.carried.has(line.attempt)) {
        // A turn of it still being transcribed may join it: the question's
        // later lines (a revisit's marker) wait, as behind any pending line.
        if (!force && line.speaker === "candidate" && line.pending && !line.choices) blocked.add(line.question);
        if (
          !force ||
          line.speaker !== "interviewer" ||
          line.key.startsWith("carried:") ||
          line.key.startsWith("asked:")
        )
          continue;
      }
      // An unplaced turn waits for the candidate. Until it is placed (or left
      // out), later lines of every question it could belong to wait too: saved
      // before it, they would read back ahead of it (`answersFromTurns` joins
      // an attempt's turns in the order they were saved). Once the call is
      // over (`force`), nothing more is waited for.
      if (line.choices) {
        // One that came to nothing (its transcript is in, and empty) has
        // nothing to place, and holds nothing back.
        const placing = line.pending || !!line.text || !!line.interim;
        if (!force && placing) line.choices.forEach((choice) => blocked.add(choice.question));
        continue;
      }
      if (question !== undefined && line.question !== question) continue;
      const onBoard = line.board && !this.provisional.has(line.attempt);
      if (blocked.has(line.question) && !onBoard) continue;
      // A marker whose question may never reach the screen waits until it does
      // (`confirm`), and the question's lines after it with it.
      if (this.provisional.has(line.attempt) && line.key.startsWith("asked:")) {
        if (!force) {
          blocked.add(line.question);
          continue;
        }
      }
      if (line.pending || this.unechoed.has(line.key)) {
        if (!force) blocked.add(line.question);
        if (line.pending || !force) continue;
      }
      if (!line.text || this.saved.has(line.key)) continue;
      ready.push(line);
    }
    return ready;
  }

  /** Lines without what the candidate said once the interviewer explained the answer (`ownWords`). */
  private own(lines: Line[]): Line[] {
    return ownWords(lines, (l) => ({
      candidate: l.speaker === "candidate",
      explained: !!l.explained,
      visit: visitOf(l),
      at: this.beganOf(l),
    }));
  }

  /** A question's lines in its current attempt, in order. */
  private current(index: number): Line[] {
    const attempt = this.attempts.get(index);
    return this.ordered().filter((line) => line.question === index && line.attempt === attempt && !line.choices);
  }

  private ordered(): Line[] {
    return [...this.lines.values()].sort((a, b) => a.seq - b.seq);
  }

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }
}

/**
 * A saved transcript with each attempt's candidate turns in the order they began
 * (`began_at`), as the backend's `in_spoken_order` reads it: they take the places
 * that attempt's timed turns had, and every other turn (a marker, a blank one, one
 * with no time or no attempt) stays where it was saved. Equal times keep save order.
 */
export function inSpokenOrder(turns: TurnIn[]): TurnIn[] {
  const slots = new Map<string, number[]>();
  turns.forEach((t, i) => {
    if (t.speaker !== "candidate" || !t.attempt_id || t.began_at == null || !t.content.trim()) return;
    const attempt = `${t.question_id}:${t.attempt_id}`;
    const places = slots.get(attempt);
    if (places) places.push(i);
    else slots.set(attempt, [i]);
  });
  const ordered = [...turns];
  for (const places of slots.values()) {
    const timed = places.map((i) => turns[i]).sort((a, b) => a.began_at! - b.began_at!);
    places.forEach((place, n) => (ordered[place] = timed[n]));
  }
  return ordered;
}

/**
 * Each question's answer from a saved transcript: the candidate's turns in its
 * latest attempt that has any (`currentAttempt`): a visit with nothing said
 * keeps the answer before it, and a new answer replaces it. A turn that names its
 * attempt (`attempt_id`) counts for that attempt wherever it was saved, so a
 * turn saved late, after a newer attempt's marker, stays with its own; its turns
 * read in the order they began (`inSpokenOrder`). A turn
 * without one (typed answers, older transcripts) belongs to the attempt open
 * where it was saved. The app's marker (`isMarker`) opens an
 * attempt, and the interviewer reading the question out again doesn't,
 * so "Ask again" keeps the attempt, and leaving the question and coming back starts a fresh one.
 * What the candidate said once the interviewer explained the answer is left out (`ownWords`).
 */
export function answersFromTurns(turns: TurnIn[], questions: BankQuestion[]): Record<string, string> {
  const asked = new Map(questions.map((q) => [q.id, markerTexts(q)] as const));
  const parts = new Map<string, string[]>(); // by attempt
  const questionOf = new Map<string, string>();
  // Where each attempt stands: its latest marker (when the question was put on
  // screen for it), or, with none, its latest answer.
  const markedAt = new Map<string, number>();
  const answeredAt = new Map<string, number>();
  // Each question's latest marker's attempt: turns that name none join it.
  const opened = new Map<string, string>();
  let unnamed = 0;
  const own = ownWords(inSpokenOrder(turns), (t) => ({
    candidate: t.speaker === "candidate",
    explained: t.kind === "explained",
    visit: `${t.question_id}:${t.attempt_id}`,
    at: t.began_at,
  }));
  own.forEach((t, i) => {
    if (!t.question_id) return;
    if (isMarker(t, asked.get(t.question_id))) {
      // Keyed by question too: an id reused on another question is another attempt.
      const attempt = `${t.question_id}:${t.attempt_id ?? `unnamed:${unnamed++}`}`;
      opened.set(t.question_id, attempt);
      markedAt.set(attempt, i);
    } else if (t.speaker === "candidate") {
      // Only a marker opens an attempt for turns that name none: before any,
      // such a turn is a whole answer of its own.
      const attempt = t.attempt_id
        ? `${t.question_id}:${t.attempt_id}`
        : (opened.get(t.question_id) ?? `before:${t.question_id}`);
      if (!t.content.trim()) return;
      questionOf.set(attempt, t.question_id);
      answeredAt.set(attempt, i);
      // Older rows with no attempt and no marker we recognise (one written in
      // an earlier format) are whole answers, each replacing the last, as the
      // read-aloud call saved them.
      const replaces = attempt.startsWith("before:");
      parts.set(attempt, replaces ? [t.content] : [...(parts.get(attempt) ?? []), t.content]);
    }
  });
  // Each question's answer is its latest attempt with words: a visit with
  // nothing said keeps the answer before it.
  const byQuestion = new Map<string, string[]>();
  for (const [attempt, question] of questionOf)
    byQuestion.set(question, [...(byQuestion.get(question) ?? []), attempt]);
  const answers: Record<string, string> = {};
  for (const [question, attempts] of byQuestion) {
    answers[question] = parts.get(currentAttempt(attempts, markedAt, answeredAt)!)!.join(" ");
  }
  return answers;
}

/**
 * Which of a question's attempts with words is its answer: the one whose
 * marker came last (the latest visit with something said). With none marked
 * (older transcripts, turns before any marker), the one answered last.
 */
function currentAttempt(
  attempts: string[],
  markedAt: Map<string, number>,
  answeredAt: Map<string, number>,
): string | undefined {
  const latest = (among: string[], at: Map<string, number>) =>
    among.reduce<string | undefined>(
      (best, a) => (best === undefined || at.get(a)! > at.get(best)! ? a : best),
      undefined,
    );
  const marked = attempts.filter((a) => markedAt.has(a));
  return marked.length ? latest(marked, markedAt) : latest(attempts, answeredAt);
}
