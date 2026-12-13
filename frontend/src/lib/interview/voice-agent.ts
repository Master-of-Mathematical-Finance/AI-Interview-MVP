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
import type { RealtimeSessionPayload, TurnIn } from "./api";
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

export const TOOL_NAMES = { next: "next_question", end: "end_interview" } as const;

export const NEXT_QUESTION_TOOL = {
  name: TOOL_NAMES.next,
  description:
    "Move to the next interview question. Call it when the candidate has finished answering the " +
    "current question, including any follow-ups (reason: answered), or asks to skip it (reason: " +
    "skipped). Returns the next question to read word for word, or says the interview is over.",
};

export const END_INTERVIEW_TOOL = {
  name: TOOL_NAMES.end,
  description:
    "End the interview early. Use only after the candidate has confirmed they want to stop. " +
    "Do not use it after the last question.",
};

export type MoveReason = "answered" | "skipped";

/**
 * Question text as the agent reads it, in «» quotes, LaTeX kept. Bank prompts
 * and titles are plain text (a database test pins this; only brain-teaser
 * solutions are HTML), so `<` and `>` are maths and stay as written.
 */
export function spokenQuestion(question: BankQuestion): string {
  const raw = question.title && question.source === "brainteaser" ? `${question.title}. ${question.prompt}` : question.prompt;
  const text = raw.replace(/«/g, '"').replace(/»/g, '"').replace(/\s+/g, " ").trim();
  return `«${text}»`;
}

const APP = "[Interview app]";
const of = (index: number, count: number) => `question ${index + 1} of ${count}`;

export const appMessages = {
  /** Sent once the call is connected; the agent greets and asks question 1. */
  ready: (question: BankQuestion, count: number) =>
    `${APP} The candidate is connected and ready. Greet them in one short sentence, then read ${of(0, count)} as written: ${spokenQuestion(question)}`,
  /** The candidate pressed Skip. */
  skipped: (from: number, to: number, question: BankQuestion, count: number) =>
    `${APP} The candidate skipped question ${from + 1} using the on-screen button. Don't comment on it. Read ${of(to, count)} now, as written: ${spokenQuestion(question)}`,
  /** The candidate skipped the last open question: the interview is over. */
  skippedLast: (from: number) =>
    `${APP} The candidate skipped question ${from + 1}, the last one. The interview is over: close it now as in step 5, and do not ask anything else.`,
  /** The candidate picked a question in the list. */
  jumped: (to: number, question: BankQuestion, count: number, answered: boolean) =>
    `${APP} The candidate picked ${of(to, count)} on screen${answered ? " to answer it again" : ""}. Read it now, as written: ${spokenQuestion(question)}`,
  /** The call reconnected (the page was hidden and shown again) mid-interview. */
  resumed: (index: number, question: BankQuestion, count: number) =>
    `${APP} The call reconnected. Briefly say you're back, then read ${of(index, count)} again, as written: ${spokenQuestion(question)}`,
  /** The candidate spoke during the wrap-up and has had their answer: close now. */
  wrapUp: () =>
    `${APP} The interview is over. Close it now as in step 5, in one or two sentences, and do not ask anything else.`,
  /** The candidate pressed "Ask again". */
  repeat: (index: number, question: BankQuestion, count: number) =>
    `${APP} The candidate asked to hear the question again. Read ${of(index, count)} again, word for word: ${spokenQuestion(question)}`,
};

/** What `next_question` returns to the agent. */
export const toolResults = {
  next: (index: number, question: BankQuestion, count: number) =>
    `Now on ${of(index, count)}${index === count - 1 ? " (the last one)" : ""}. Read it as written: ${spokenQuestion(question)}`,
  over: () =>
    "That was the last question. The interview is over: close it now as in step 5 (thank the candidate, say their feedback is being prepared) and do not ask anything else.",
  ended: () =>
    "The interview has ended at the candidate's request. Close it now as in step 5 and do not ask anything else.",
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
  speaker: "interviewer" | "candidate";
  text: string;
  pending: boolean;
  /** What has been transcribed so far of a turn still pending. */
  interim: string;
  /**
   * A new attempt's marker that can't be saved yet: a turn from the earlier
   * attempt may still be reported, and it must be saved before this marker.
   */
  held?: boolean;
  /**
   * Shown but never saved: a turn of a superseded attempt reported after the
   * newer attempt was saved. Saved, it would read back as part of the newer one.
   */
  unsaved?: boolean;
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
    const waiting = parts.some((c) => c.type === "input_audio" && (c.transcript === null || c.transcript === undefined));
    return { speaker: "candidate", text, pending: waiting };
  }
  return { speaker: "interviewer", text, pending: item.status === "in_progress" };
}

/** The question as the app records it when it puts the question on screen. */
export function askedText(question: BankQuestion): string {
  return plainText(question.title ? `${question.title}. ${question.prompt}` : question.prompt);
}

/**
 * Ties every spoken line to the question on screen when the line *began*.
 * Transcripts arrive late (the interviewer may already have moved on when the
 * candidate's last sentence is transcribed), so a line keeps the question it
 * was first seen under, and is saved once it is complete.
 */
export class TranscriptLog {
  private lines = new Map<string, Line>();
  private seq = 0;
  private placed = 0;
  private saved = new Set<string>();
  private failed = new Set<string>();
  private listeners = new Set<() => void>();

  /**
   * Records the official question text when a question is put on screen, and
   * returns the marker's key. With `held`, the marker (and the question's lines
   * after it) isn't saved until `release`d, or the call is over.
   */
  asked(index: number, question: BankQuestion, { held = false }: { held?: boolean } = {}): string {
    const key = `asked:${index}:${this.seq}`;
    const text = askedText(question);
    this.lines.set(key, { key, seq: this.seq++, question: index, speaker: "interviewer", text, pending: false, interim: "", held });
    this.notify();
    return key;
  }

  /** A held marker can be saved now: the attempt before it is sealed. */
  release(key: string) {
    const line = this.lines.get(key);
    if (!line?.held) return;
    this.lines.set(key, { ...line, held: false });
    this.notify();
  }

  /**
   * The candidate started speaking: files the turn under `current` now, before
   * its history item or transcript exists, and keeps it pending until the
   * transcript lands (or `drop`). With `before`, the turn belongs to an earlier
   * attempt and is ordered just before that line (the next attempt's marker).
   */
  reserve(itemId: string, current: number, before?: number, { save = true }: { save?: boolean } = {}) {
    if (this.lines.has(itemId)) return;
    this.lines.set(itemId, {
      ...(save ? {} : { unsaved: true }),
      key: itemId,
      // Placed before the line at `before` (a `mark()`), after any placed there earlier.
      seq: before === undefined ? this.seq++ : before - 0.5 + ++this.placed * 1e-6,
      question: current,
      speaker: "candidate",
      text: "",
      pending: true,
      interim: "",
    });
    this.notify();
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
    if (line) this.lines.set(itemId, { ...line, pending: false, text: line.text || line.interim, interim: "" });
    this.notify();
  }

  /**
   * The line is gone (the call dropped or ended): what was heard of each turn
   * still being transcribed becomes its final text, under the question and
   * attempt it began in. Turns with nothing heard stay pending.
   */
  keepInterim() {
    for (const line of this.lines.values()) {
      if (!line.pending || !line.interim) continue;
      this.failed.add(line.key);
      this.lines.set(line.key, { ...line, pending: false, text: line.text || line.interim, interim: "" });
    }
    this.notify();
  }

  /** Reads the SDK's latest history; new lines belong to `current`. */
  observe(history: HistoryItem[], current: number) {
    for (const item of history) {
      const read = readItem(item);
      if (!read) continue;
      const known = this.lines.get(item.itemId);
      const failed = this.failed.has(item.itemId);
      const pending = read.pending && !failed;
      this.lines.set(item.itemId, {
        key: item.itemId,
        seq: known?.seq ?? this.seq++,
        question: known?.question ?? current,
        ...(known?.unsaved ? { unsaved: true } : {}),
        ...read,
        // A failed transcript keeps what was heard of it.
        text: read.text || (failed ? (known?.text ?? "") : ""),
        pending,
        interim: pending ? (known?.interim ?? "") : "",
      });
    }
    this.notify();
  }

  /** The candidate's words for one question since it was last asked, oldest first. */
  candidateText(index: number): string {
    let parts: string[] = [];
    for (const line of this.ordered()) {
      if (line.question !== index) continue;
      if (line.key.startsWith("asked:")) parts = [];
      else if (line.speaker === "candidate" && line.text) parts.push(line.text);
    }
    return parts.join(" ");
  }

  /** What is being transcribed right now for one question since it was last asked (not yet final). */
  interimText(index: number): string {
    let parts: string[] = [];
    for (const line of this.ordered()) {
      if (line.question !== index) continue;
      if (line.key.startsWith("asked:")) parts = [];
      else if (line.pending && line.interim) parts.push(line.interim);
    }
    return parts.join(" ");
  }

  /** A marker for `spokeSince`. */
  mark(): number {
    return this.seq;
  }

  /** Whether the interviewer has finished a line that began after `mark`. */
  spokeSince(mark: number): boolean {
    return this.ordered().some(
      (l) => l.seq >= mark && l.speaker === "interviewer" && !l.key.startsWith("asked:") && !l.pending && l.text,
    );
  }

  /** Whether these lines (by item id) have all come in complete, with some words. Lines not seen yet aren't in. */
  linesIn(itemIds: string[]): boolean {
    const lines = itemIds.map((id) => this.lines.get(id));
    return lines.length > 0 && lines.every((l) => l && !l.pending) && lines.some((l) => l?.text);
  }

  /** Whether a question's lines (or, without `index`, any line) still await a transcript. */
  hasPending(index?: number): boolean {
    return this.ordered().some((l) => (index === undefined || l.question === index) && l.pending);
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
   * The complete lines not yet saved, as turns, and marks them saved. Pass
   * `question` to take one question's lines; omit it to take everything left.
   * If the save fails, hand the keys back to `unsave`.
   *
   * A saved transcript is read back in order (`answersFromTurns`), so each
   * question's lines are taken in the order they began, and never past one that
   * still awaits its transcript: a late answer to an earlier attempt can't land
   * after the marker of a newer one. With `force` (the call is over) lines that
   * will never complete are skipped instead.
   */
  takeUnsaved(
    questions: BankQuestion[],
    question?: number,
    { force = false }: { force?: boolean } = {},
  ): { turns: TurnIn[]; keys: string[] } {
    const turns: TurnIn[] = [];
    const keys: string[] = [];
    const blocked = new Set<number>();
    for (const line of this.ordered()) {
      if (question !== undefined && line.question !== question) continue;
      if (line.unsaved) continue;
      if (blocked.has(line.question)) continue;
      // Not saved past a turn awaiting its transcript, or a held marker; once
      // the call is over, a held marker is saved and a pending turn skipped.
      if (line.pending || (line.held && !force)) {
        if (!force) blocked.add(line.question);
        continue;
      }
      if (!line.text || this.saved.has(line.key)) continue;
      this.saved.add(line.key);
      // Only the app's own marker may carry the exact question text: a saved
      // transcript treats it as the start of a fresh attempt (`answersFromTurns`).
      // The interviewer reading the question out word for word adds nothing to it.
      if (this.isVerbatimReading(line, questions)) continue;
      keys.push(line.key);
      turns.push({ speaker: line.speaker, content: line.text, question_id: questions[line.question]?.id ?? null });
    }
    return { turns, keys };
  }

  unsave(keys: string[]) {
    for (const key of keys) this.saved.delete(key);
  }

  /**
   * Whether complete lines (of one question, or of any) are still waiting to be
   * saved. Lines held back (a held marker and what follows it) only count with `force`.
   */
  hasUnsaved(questions: BankQuestion[], question?: number, { force = false }: { force?: boolean } = {}): boolean {
    const held = new Set<number>();
    return this.ordered().some((l) => {
      if (question !== undefined && l.question !== question) return false;
      if (l.unsaved) return false;
      if (l.held && !force) held.add(l.question);
      if (held.has(l.question)) return false;
      return !l.pending && !!l.text && !this.saved.has(l.key) && !this.isVerbatimReading(l, questions);
    });
  }

  private isVerbatimReading(line: Line, questions: BankQuestion[]): boolean {
    const question = questions[line.question];
    return (
      line.speaker === "interviewer" && !line.key.startsWith("asked:") && !!question && line.text === askedText(question)
    );
  }

  private ordered(): Line[] {
    return [...this.lines.values()].sort((a, b) => a.seq - b.seq);
  }

  private notify() {
    for (const listener of [...this.listeners]) listener();
  }
}

const sameTurn = (a: TurnIn, b: TurnIn) =>
  a.speaker === b.speaker && a.content === b.content && (a.question_id ?? null) === (b.question_id ?? null);

/**
 * Whether a batch of turns is in a saved transcript, in order and together: a
 * save whose request timed out may still have landed, and must not be sent twice.
 */
export function landedIn(saved: TurnIn[], batch: TurnIn[]): boolean {
  if (!batch.length) return true;
  for (let i = saved.length - batch.length; i >= 0; i--) {
    if (batch.every((turn, j) => sameTurn(saved[i + j], turn))) return true;
  }
  return false;
}

/**
 * Each question's answer from a saved transcript: the candidate's turns since
 * the app last put the question on screen. The app's marker is the only saved
 * interviewer turn that is exactly the question's text (`TranscriptLog` drops
 * word-for-word readings), so "Ask again" keeps the answer and leaving the
 * question and coming back starts a fresh one.
 */
export function answersFromTurns(turns: TurnIn[], questions: BankQuestion[]): Record<string, string> {
  const asked = new Map(questions.map((q) => [q.id, askedText(q)] as const));
  const answers: Record<string, string[]> = {};
  for (const t of turns) {
    if (!t.question_id) continue;
    if (t.speaker === "interviewer" && asked.get(t.question_id) === t.content) answers[t.question_id] = [];
    else if (t.speaker === "candidate") (answers[t.question_id] ??= []).push(t.content);
  }
  return Object.fromEntries(
    Object.entries(answers)
      .filter(([, parts]) => parts.length)
      .map(([id, parts]) => [id, parts.join(" ")]),
  );
}
