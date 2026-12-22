"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { Orb, type OrbMode } from "@/components/interview/orb";
import { Icon } from "@/components/ui/icons";
import { ApiError } from "@/lib/api";
import { topicName } from "@/lib/bank";
import type { BoardKind, InterviewApi, InterviewSession, TurnIn, Voice } from "@/lib/interview/api";
import { goToQuestion, starPart, skipQuestion, startCall, submitAnswer, type CallState } from "@/lib/interview/call";
import type {
  ToolCall,
  VoiceEvents,
  VoiceHandlers,
  VoiceSession,
  VoiceSessionFactory,
} from "@/lib/interview/realtime-session";
import { AudioClock, placeTurn, speechPaddingMs, type Span } from "@/lib/interview/audio-clock";
import { TranscriptLog, appMessages, toolResults, type BoardPoint, type MoveReason } from "@/lib/interview/voice-agent";

import { keyProblem, readOpenAIKey, type KeyProblem } from "@/lib/openai-key";

import { Board } from "./board";
import { PlaceAnswer, QuestionRail, QuestionText } from "./call-parts";
import { SaveRetry } from "./save-retry";
import type { CallResult } from "./interview-call";

type Phase = "connecting" | "live" | "closing" | "ending";

/** Seconds since a `Date.now()` time (read when the call ends, never during render). */
const secondsSince = (start: number) => (Date.now() - start) / 1000;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Visit {
  /** When the question was asked to go on screen (performance.now()). */
  at: number;
  /**
   * When the screen surely showed it: the commit of the render that put it
   * there (undefined until then). Between `at` and this, the move is uncertain.
   */
  shownBy?: number;
  /** Passed over before any render showed it (moves batched into one render): never on screen. */
  superseded?: boolean;
  question: number;
  /** The log's position at the visit's marker: turns from earlier visits are shown before it. */
  mark: number;
  /** The visit's attempt at its question: its turns are saved with it. */
  attempt: string;
  /** The move count when it went on screen: a reply begun once the server knew of that move belongs to it. */
  moves: number;
}

/** A candidate turn and the visits (indices into the shown visits) it may have begun in: one, once placed. */
interface TurnOrigin {
  itemId: string;
  visits: number[];
  /** The earliest its speech can have begun (performance.now()): a reply to it answers no newer a screen. */
  from: number;
}

/** A response whose visit waits on turns the candidate hasn't placed yet. */
interface UnsettledResponse {
  /** The turns it replies to. */
  turns: TurnOrigin[];
  /** The moves the server knew of when it began. */
  serverMoves: number;
  /** The latest visit when it began. */
  latest: number;
  /** Tool calls waiting for it to settle. */
  waiting: (() => void)[];
  /**
   * Its connection is gone: its tool calls were refused, and `turns` and
   * `latest` index these visits, the ones that connection saw. Its lines are
   * still filed once the candidate places the turns it replied to.
   */
  retired?: Visit[];
}

/** How long to wait for the goodbye before ending anyway. */
const CLOSING_TIMEOUT_MS = 15_000;
/** How long the microphone prompt and the connection may take before falling back. */
const CONNECT_TIMEOUT_MS = 45_000;
/** How long to keep the line open after the end for what was said to be transcribed. */
const DRAIN_MS = 5_000;
/**
 * After End, how long to keep listening for speech the server heard just
 * before it but hasn't reported yet (its speech-start event still on its way).
 * Tests that don't exercise it set it to 0.
 */
export const endTiming = { graceMs: 1000 };
/** How long the final save may take before the line is closed anyway (it's retried after). */
const FINAL_SAVE_MS = 5_000;
/** How many times the agent tries to have an explanation recorded before it is told to move on. */
const EXPLANATION_SAVES = 3;
/** How long one save request may take before it is abandoned (and its batch sent again, under the same id). */
export const SAVE_TIMEOUT_MS = 10_000;

export const SIGNED_OUT = "You've been signed out. Sign in again to go on.";
const OFFLINE = "We couldn't reach the interview service. Check your internet connection, then try again.";
/** Causes known by the error's name: the browser's for the microphone, and `fetch`'s when offline (a TypeError). */
const CAUSES: Record<string, string> = {
  NotAllowedError: "The browser didn't allow the microphone. Allow it for this site, then try again.",
  NotFoundError: "No microphone was found. Connect one, then try again.",
  NotReadableError: "The microphone couldn't be opened. Another app may be using it: close that, then try again.",
  TypeError: OFFLINE,
  NetworkError: OFFLINE,
};

/** Why the voice call couldn't start, for the candidate. */
function startFailure(error: unknown, problem: KeyProblem): string {
  if (problem === "rejected") return "OpenAI didn't accept your key.";
  if (problem === "missing") return "The live interviewer needs your OpenAI key, and this tab has none.";
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 429) return "You've reached the limit of live calls for now. Wait a while before trying again.";
  if (status === 401) return SIGNED_OUT;
  if (status >= 500) return "The live interviewer is unavailable just now. Try again in a moment.";
  return CAUSES[(error as Error | null)?.name ?? ""] ?? "The voice interviewer couldn't start.";
}

/**
 * The id a visit's explanation is saved under: always the same one, also after a
 * reload, so the server stores one record however often it is sent.
 */
export async function explanationBatchId(questionId: string, attempt: string): Promise<string> {
  const bytes = new TextEncoder().encode(`explained:${questionId}:${attempt}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/** Runs a request with a deadline: past it, the request is aborted and this rejects. */
export async function withDeadline<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("The save timed out"));
    }, SAVE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the interview needs to carry on when the voice call can't: in the read-aloud call, or in a new voice call. */
export interface Handoff {
  /** Where the interview is, with the answers given so far. */
  state: CallState;
  /** When the interview began (ms). */
  startedAt: number;
  /** Why the voice call stopped, for the candidate. */
  reason: string;
  /** What is wrong with the student's OpenAI key, if that is why. */
  problem: KeyProblem;
  /** The key it was tried with. */
  key: string | null;
  /** For a new voice call: the candidate had muted, typed this and not sent it, and the interviewer had begun. */
  muted: boolean;
  typed: Record<number, string>;
  started: boolean;
  /**
   * Unsent words to carry on from, by question: what was typed and not sent,
   * and for the current question what was said too.
   */
  drafts: Record<number, string>;
  /** Saving what was said; resolves `false` if some of it couldn't be saved. */
  saved: Promise<boolean>;
  /** Tries again to save what couldn't be; resolves `true` once everything is saved. */
  retrySave: () => Promise<boolean>;
  /** The candidate said something in the voice call, in any attempt (it is saved and scored). */
  spoke: boolean;
  /** What the interviewer put on each question's board. */
  boards: BoardPoint[][];
}

function statusMessage(
  phase: Phase,
  s: { muted: boolean; agent: boolean; candidate: boolean; thinking: boolean; placing: boolean; dropped: boolean },
): React.ReactNode {
  if (phase === "connecting") return "Connecting to your interviewer… allow the microphone if asked.";
  if (phase === "closing") return "Wrapping up…";
  if (phase === "ending" && s.placing)
    return s.dropped
      ? "The voice call dropped. Choose a question for the answer above, or leave it out, to carry on."
      : "Choose a question for the answer above, or leave it out, to finish.";
  if (phase === "ending") return "Saving your answers…";
  if (s.candidate && !s.muted)
    return (
      <>
        <span className="rec" /> Listening…
      </>
    );
  if (s.agent)
    return (
      <>
        <Icon name="volume" /> Interviewer speaking.{s.muted ? "" : " Talk any time to interrupt."}
      </>
    );
  if (s.thinking) return "Interviewer thinking…";
  if (s.muted) return "You're muted. Unmute to answer.";
  return "Your turn. Answer out loud, or type your answer.";
}

/**
 * The live call with the OpenAI voice agent: the interviewer speaks, listens,
 * asks follow-ups and moves through the questions itself (`next_question`).
 * The screen follows it, files what was said under each question and saves it.
 */
/**
 * Where a reloaded interview picks up: each question's saved answer (from the
 * restored log), on the first question with none, or on the last if every
 * question has one. With nothing restored, the start of the call.
 */
function resumeCall(count: number, log: TranscriptLog): CallState {
  const state = startCall(count);
  const answers = state.answers.map((_, i) => {
    const text = log.answerText(i);
    return text ? { text, typed: false } : undefined;
  });
  const visited = answers.flatMap((a, i) => (a || log.hasAttempt(i) ? [i] : []));
  if (!visited.length) return state;
  const open = answers.findIndex((a) => !a);
  const current = open === -1 ? count - 1 : open;
  return { ...state, current, answers, seen: [...new Set([...visited, current])] };
}

export function VoiceCallScreen({
  session,
  label,
  voice,
  api,
  connect,
  onFinish,
  onFallback,
  saved,
  resume,
}: {
  session: InterviewSession;
  label: string;
  voice: Voice;
  api: InterviewApi;
  connect: VoiceSessionFactory;
  onFinish: (result: CallResult) => void;
  /** The voice call couldn't start or dropped: the candidate chooses how to carry on. */
  onFallback: (handoff: Handoff) => void;
  /** What the interview already saved, when it is reloaded mid-interview: the call carries on from it. */
  saved?: TurnIn[];
  /** The voice call before this one, when the candidate tries again: `saved` has what was said in it. */
  resume?: Handoff;
}) {
  const questions = session.questions;
  const count = questions.length;
  // Reloaded mid-interview: what was saved is in the log (never saved again),
  // and the call picks up where it was, each question with its saved attempt.
  const [log] = useState(() => {
    const restored = new TranscriptLog();
    if (saved?.length) restored.restore(saved, questions);
    return restored;
  });
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  const [phase, setPhase] = useState<Phase>("connecting");
  const [call, setCall] = useState<CallState>(() => resume?.state ?? resumeCall(count, log));
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [candidateSpeaking, setCandidateSpeaking] = useState(false);
  // The latest reply, while it is under way and hasn't been heard yet.
  const [thinking, setThinking] = useState<string>();
  const [muted, setMuted] = useState(resume?.muted ?? false);
  const mutedRef = useRef(muted);
  // The call dropped: the read-aloud call takes over once every turn is placed.
  const [dropped, setDropped] = useState(false);
  const [typing, setTyping] = useState(Boolean(resume?.typed[resume.state.current]));
  // Unsent typed answers, kept per question so moving on doesn't send or lose them.
  const [typed, setTyped] = useState<Record<number, string>>(resume?.typed ?? {});
  const [elapsed, setElapsed] = useState(0);
  // Some answers couldn't be saved: scoring waits for "Try again".
  const [unsaved, setUnsaved] = useState(false);
  /** The reply that put up the latest point. */
  const pointFrom = useRef<string>(undefined);
  const retrySave = useRef<(() => void) | null>(null);

  const stageRef = useRef<HTMLElement>(null);
  const callRef = useRef(call);
  const voiceRef = useRef<VoiceSession | null>(null);
  const startedAt = useRef(resume?.startedAt ?? 0);
  // A reloaded interview already under way is picked up, not started over.
  const started = useRef(resume?.started || call.answers.some(Boolean) || call.seen.length > 1);
  // Question 1 has been put to the candidate (its first attempt), once, before the first connection.
  const askedFirst = useRef(false);
  const ended = useRef(false);
  const connected = useRef(false);
  // The connection's audio is flowing (the server reported speech), even if
  // `connect()` hasn't resolved yet: End can commit and drain it.
  const flowing = useRef(false);
  // The browser applied the server's answer: the microphone's audio can reach
  // the server from now on, before any speech is reported or `connect()` resolves.
  const carrying = useRef(false);
  // Settles when the current connection's `connect()` does (either way).
  const opening = useRef<Promise<unknown>>(Promise.resolve());
  // End is draining the connection (committing and waiting for transcripts):
  // the transport is End's to close, even if connecting finishes meanwhile.
  const draining = useRef(false);
  const speakingRef = useRef(false);
  // The goodbye: when it began (a log mark), the fallback timer, the reply that
  // says it (the latest response begun since, so not the one that called the
  // tool), replies the candidate cut off, and whether the goodbye played out.
  // If the candidate speaks during the wrap-up, the next reply answers them
  // (`reply`), not the goodbye: once it has played, the app asks for the
  // goodbye, and only a reply begun after that counts (`heard` until then).
  const closing = useRef<{
    mark: number;
    timer: ReturnType<typeof setTimeout>;
    goodbye?: string;
    cut: Set<string>;
    played: boolean;
    heard: boolean;
    /** Candidate turns begun during the wrap-up. */
    turns: number;
    reply?: string;
    /**
     * The server knows the interview is over. A move the agent made itself
     * (a tool call) it knows already; after an on-screen skip, a reply it began
     * before the app's message arrived is an ordinary reply, not the goodbye.
     */
    confirmed: boolean;
    /**
     * The goodbye is a reply the app asks for (after an on-screen skip, or a
     * wrap-up request): a reply the server begins on its own answers speech
     * already in flight, and is no goodbye. After a tool call the server goes
     * on by itself, so its next reply is.
     */
    requested: boolean;
    /**
     * The app message the goodbye replies to (when the app asks for it): only a
     * reply asked for once it was said is the goodbye, not one asked for
     * earlier (to a typed answer) that starts meanwhile.
     */
    request?: number;
  } | null>(null);
  const saves = useRef(new Set<Promise<void>>());
  // Questions left behind whose late lines (a transcript that landed after their
  // save, or a turn of an earlier attempt reported only now) are being saved.
  const late = useRef(new Set<number>());
  // The screen was unmounted (or hidden): nothing may end the interview from it.
  const disposed = useRef(false);
  // The result of an interview that ended while the screen was hidden, handed on
  // if it is shown again.
  const heldResult = useRef<CallResult | null>(null);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  // Bumped whenever the screen changes question (or the candidate asks to hear it
  // again); a tool call from a response that began before the latest bump is
  // stale (`responseMoves` notes each response's).
  const moves = useRef(0);
  // When each move was made (performance.now()), so a turn knows the moves made
  // when its speech began: "Ask again" moves without a new visit.
  const moveTimes = useRef<{ at: number; moves: number }[]>([]);
  const responseMoves = useRef(new Map<string, number>());
  // The candidate's last turn before each reply of the server's own: the one it answers.
  const answeredTurns = useRef(new Map<string, string>());
  // The candidate's latest turn, until its reply shows whether it asked to move.
  const undecided = useRef<string | null>(null);
  // Replies the app asked for from more than one screen at once: their tool calls are refused.
  const mixedReplies = useRef(new Set<string>());
  // The connection's opening message (`ready`, `resumed`) has reached the
  // server. A response begun before then (to speech while connecting) was made
  // without it: its tool calls are stale, so the screen can't move before the
  // interviewer has been told where the interview is.
  const opened = useRef(false);
  const beforeOpening = useRef(new Set<string>());
  // The move count as far as the server knows: an app message about a move
  // reaches it a little later, and a reply it begins before then belongs to the
  // screen as it was.
  const serverMoves = useRef(0);
  // Each visit to a question: when it went on screen (performance.now()) and its
  // marker's place in the log. A turn belongs to the visit on screen when its
  // speech began, which the server reports in ms of the call's audio
  // (`AudioClock` maps that onto the screen's clock). Each visit is an attempt
  // at its question: a turn is saved with its visit's attempt, so it reads back
  // with it however late it was reported.
  const audioClock = useRef(new AudioClock(0));
  // When this connection began, and when it was about to apply the server's
  // answer: its audio began no earlier than either.
  const connectAt = useRef(0);
  // The earliest the latest turn can have begun: a later turn began after it.
  const lastTurnFrom = useRef(-Infinity);
  // How much audio before the speech itself a reported speech start includes.
  const speechPadding = useRef(speechPaddingMs());
  const answerAt = useRef<number | undefined>(undefined);
  const shown = useRef<Visit[]>([]);
  // A batch whose save failed or timed out (it may have landed): it is sent
  // again, unchanged and under the same id, before anything newer, so the server
  // stores it once.
  const unsent = useRef<{ turns: TurnIn[]; batchId: string } | null>(null);
  // How many tries to record an explanation failed, by question and attempt.
  const unsavedExplanations = useRef(new Map<string, number>());
  // The spoken lines each reply added (by response id), so the goodbye is known by its own words.
  const responseItems = useRef(new Map<string, string[]>());
  // The candidate turn under way, with the visits (indices into `shown`) it may
  // have begun in; and the turns that ended since the last reply began. The
  // server replies to a turn once it ends: a reply to speech begun on an earlier
  // visit answers that visit, not the one on screen.
  const turnOrigin = useRef<TurnOrigin | null>(null);
  const endedTurns = useRef<TurnOrigin[]>([]);
  // The visit the candidate placed an ambiguous turn in (null: left out).
  const placements = useRef(new Map<string, number | null>());
  // Each response's visit (an index into `shown`): the latest one the server knew
  // of when the response began.
  const responseVisits = useRef(new Map<string, number>());
  // Responses to a turn the candidate hasn't placed yet: until they do, nothing
  // says which visit the reply answers, so its lines are held and its tool calls wait.
  const unsettled = useRef(new Map<string, UnsettledResponse>());
  // The visits each ambiguous turn may have begun in, in the order the candidate is offered them.
  const unplacedVisits = useRef(new Map<string, number[]>());
  // Turns placed while a visit among their choices wasn't on screen yet: where
  // their speech began, so they can be placed again if that visit never is.
  const provisionalTurns = useRef(new Map<string, { span: Span; began: number; visits: number[] }>());
  // `supersede`, for the commit of a render (set after every render).
  const supersedeRef = useRef<(k: number) => void>(() => {});

  const setCallState = (next: CallState) => {
    callRef.current = next;
    setCall(next);
  };

  // A visit is on screen once the render showing its question commits: a move
  // asked for is uncertain until then (a turn begun meanwhile is the candidate's
  // to place). Any earlier visit still waiting was passed over in the same
  // render: it never appeared, so no turn can be placed in it.
  useLayoutEffect(() => {
    const visits = shown.current;
    const last = visits[visits.length - 1];
    if (!last || last.shownBy !== undefined || call.current !== last.question) return;
    const now = performance.now();
    visits.forEach((v, k) => {
      if (v.shownBy !== undefined) return;
      v.shownBy = now;
      if (v === last) log.confirm(v.attempt);
      else supersedeRef.current(k);
    });
    // Every visit is settled now: no turn's placement waits on one.
    provisionalTurns.current.clear();
  }, [call, log]);

  /** Sends a batch; one that fails is kept, to go first next time. */
  const send = async (batch: { turns: TurnIn[]; batchId: string }) => {
    try {
      await withDeadline((signal) => api.saveTurns(session.id, batch.turns, { signal, batchId: batch.batchId }));
      unsent.current = null;
      return true;
    } catch {
      unsent.current = batch;
      return false;
    }
  };

  /**
   * Saves complete lines, one request at a time and in order, each batch under
   * its own id. A batch whose request fails or times out is sent again, as it
   * was and under the same id, before anything newer: the server stores a batch
   * once, so one that had landed after all isn't stored twice. Resolves `false`
   * if a request failed.
   */
  const save = (question?: number, force = false): Promise<boolean> => {
    const run = saveQueue.current.then(async () => {
      if (unsent.current && !(await send(unsent.current))) return false;
      const { turns } = log.takeUnsaved(questions, question, { force });
      if (!turns.length) return true;
      return send({ turns, batchId: crypto.randomUUID() });
    });
    saveQueue.current = run;
    return run;
  };

  /**
   * Has an explanation of a question's answer, starting as it is sent, recorded on the
   * server, ahead of lines still waiting for a transcript. Resolves whether it
   * is: only then does it count, and may the agent explain. `wanted` says, after
   * each wait, whether the candidate is still on the visit it is for: nothing is
   * recorded once they aren't.
   *
   * A try that failed is dropped (the candidate may answer meanwhile): the next
   * one starts later. It may still have been stored, or yet be, so every try for
   * a visit goes under one id, of which the server stores one, and the record
   * that counts is the one the server has.
   */
  const saveExplanation = (question: number, attempt: string, wanted: () => boolean): Promise<boolean> => {
    const run = saveQueue.current.then(async () => {
      if (unsent.current && !(await send(unsent.current))) return false;
      if (!wanted() || log.isProvisional(question)) return false;
      const explanation = log.explanation(question, performance.now(), questions);
      if (!explanation) return true;
      const { marker, record } = explanation;
      if (marker && !(await send({ turns: [marker], batchId: crypto.randomUUID() }))) return false;
      const stored = () =>
        withDeadline((signal) => api.turns(session.id, signal)).then((turns) =>
          turns.find((t) => t.kind === "explained" && t.attempt_id === attempt && t.question_id === record.question_id),
        );
      const batchId = await explanationBatchId(record.question_id!, attempt);
      if (!wanted()) return false;
      record.began_at = Math.round(performance.timeOrigin + performance.now()); // what was said while it waited counts
      const landed = await withDeadline((signal) => api.saveTurns(session.id, [record], { signal, batchId })).then(
        () => true,
        () => false,
      );
      // An earlier try may have been stored in its place: only then is it read back.
      const known = landed && !unsavedExplanations.current.has(`${question}:${attempt}`);
      const found = known ? record : ((await stored().catch(() => undefined)) ?? (landed ? record : undefined));
      if (found) log.recorded(question, found);
      return !!found;
    });
    saveQueue.current = run;
    return run;
  };

  /**
   * Saves a question's lines once its last transcript lands. A transcript can
   * still land after the wait times out, while the save is in flight: then the
   * question is saved again (or, still waiting, when it lands: `saveLeftBehind`).
   */
  const saveLater = (question: number): Promise<void> => {
    const p = log
      .settled(question)
      .then(() => save(question))
      .then((ok) => {
        if (ok && !log.hasPending(question) && log.hasUnsaved(question)) saveLater(question);
      })
      .finally(() => saves.current.delete(p));
    saves.current.add(p);
    return p;
  };

  /**
   * Saves the complete lines of questions no longer on screen: transcripts that
   * landed after their question's save, and turns of earlier attempts reported
   * late. The question on screen is saved when it is left.
   */
  const saveLeftBehind = () => {
    const current = callRef.current.current;
    questions.forEach((_, question) => {
      if (question === current || late.current.has(question)) return;
      if (log.hasPending(question) || !log.hasUnsaved(question)) return;
      late.current.add(question);
      void saveLater(question).finally(() => late.current.delete(question));
    });
  };

  /** A connection closed mid-call: keep what was heard of its turns, and save it where it belongs. */
  const connectionClosedRef = useRef(() => {});
  const saveLeftBehindRef = useRef(() => {});
  const forgetResponsesRef = useRef(() => {});
  const settleResponsesRef = useRef<(giveUp?: boolean) => void>(() => {});
  useEffect(() => {
    connectionClosedRef.current = () => {
      log.connectionClosed();
      saveLeftBehind();
      void saveLater(callRef.current.current);
    };
    saveLeftBehindRef.current = saveLeftBehind;
  });

  /**
   * Saves everything; while some of it can't be saved, shows "Try again" and
   * waits for it (scoring reads the saved transcript, so it can't go first).
   */
  const saveOrWait = async (): Promise<boolean> => {
    while (!(await flush())) {
      // Gone: no one can press "Try again". Carried on if the screen is shown again.
      if (disposed.current) return false;
      setUnsaved(true);
      await new Promise<void>((resolve) => (retrySave.current = resolve));
      retrySave.current = null;
      if (disposed.current) return false;
      setUnsaved(false);
    }
    return true;
  };

  /** Saves everything said so far (one retry). Resolves `false` if some of it couldn't be saved. */
  const flush = async (): Promise<boolean> => {
    // The call is over: every reply is filed, even one whose turn was never placed.
    settleResponsesRef.current(true);
    // Lines still waiting for a transcript never get one.
    await Promise.all(saves.current);
    await save(undefined, true);
    if (unsent.current || log.hasUnsaved(undefined, { force: true })) await save(undefined, true);
    return !unsent.current && !log.hasUnsaved(undefined, { force: true });
  };

  // The screen went away while a failed final save waited for "Try again":
  // the rest of the ending (`complete`) carries on if it is shown again.
  const unfinished = useRef(false);

  /**
   * Ends the interview and hands the answers on for scoring. Stops listening
   * first but keeps the line open (briefly, with the microphone muted) so what
   * the candidate had just said is still transcribed, and saves it all before
   * closing; `drain: false` when the line is gone. A save that fails or stalls
   * is retried after the line is closed ("Try again"), before scoring.
   */
  const finish = async ({ drain = true } = {}) => {
    if (ended.current) return;
    ended.current = true;
    if (closing.current) clearTimeout(closing.current.timer);
    setPhase("ending");
    const voiceSession = voiceRef.current;
    if (voiceSession && (connected.current || flowing.current || carrying.current) && drain) {
      draining.current = true;
      voiceSession.mute(true);
      voiceSession.endTurn();
      // Still connecting, and no speech reported yet, but audio may already have
      // reached the server: let the line come up, so speech it is still
      // detecting is reported and committed. (Reported speech means the line
      // already carries the server's events.)
      if (!connected.current && !flowing.current) {
        await Promise.race([opening.current, delay(DRAIN_MS)]);
        voiceSession.endTurn();
      }
      // Speech the server heard just before End may not be reported yet (no
      // turn is in the log to wait for): keep listening a moment, then end any
      // turn that began meanwhile so it is transcribed too.
      if (endTiming.graceMs > 0) {
        await delay(endTiming.graceMs);
        voiceSession.endTurn();
      }
      await log.settled(undefined, DRAIN_MS);
      // Save what is complete while the line is open, in order: nothing past a
      // turn still being transcribed (its final transcript may land during this
      // save, and must go before what was said after it).
      await Promise.race([Promise.all(saves.current).then(() => save()), delay(FINAL_SAVE_MS)]);
    }
    draining.current = false;
    voiceSession?.close();
    // No transcript comes after this: keep what was heard of the turns still
    // being transcribed (their best version now), under the questions they answered.
    log.keepInterim();
    await complete();
  };

  /** The end of the ending: everything placed and saved, then the result handed on. */
  const complete = async () => {
    // Turns no signal could place wait for the candidate to say where they go.
    // What is complete ahead of them is saved meanwhile: the candidate may leave
    // the page at the prompt, and then nothing else would save it.
    if (log.unplaced().length) void save();
    await log.placed();
    if (!(await saveOrWait())) {
      unfinished.current = true;
      return;
    }
    const answers: Record<string, string> = {};
    questions.forEach((q, i) => {
      const text = log.answerText(i);
      if (text) answers[q.id] = text;
    });
    // An answer from an earlier attempt still counts: it was said and is scored,
    // even when the candidate came back to the question and ended without a new one.
    const result = { answers, spoke: log.spoke(), seconds: secondsSince(startedAt.current) };
    // Left the page meanwhile: what was said is saved, but scoring (and leaving
    // for the summary) waits until the screen is shown again, if it ever is.
    if (disposed.current) {
      heldResult.current = result;
      return;
    }
    onFinish(result);
  };

  /**
   * The interview is over: let the interviewer say goodbye, then end.
   * `confirmed: false` when the server hasn't heard yet (`confirmClosing`).
   */
  const startClosing = ({ confirmed = true, requested = false } = {}) => {
    if (closing.current) return closing.current;
    // Ended by a tool call, with speech under way or ended and no reply begun
    // to it yet: the server's next reply answers that speech, not the goodbye.
    // As for speech during the wrap-up, the app asks for the goodbye after it.
    // (When the app asks for the goodbye, only a reply it asked for counts.)
    const speechPending = !requested && (turnOrigin.current !== null || endedTurns.current.length > 0);
    closing.current = {
      mark: log.mark(),
      timer: setTimeout(() => void finish(), CLOSING_TIMEOUT_MS),
      cut: new Set(),
      played: false,
      heard: speechPending,
      turns: speechPending ? 1 : 0,
      confirmed,
      requested,
    };
    setPhase("closing");
    return closing.current;
  };

  const checkClosed = () => {
    const c = closing.current;
    // The goodbye reply's audio played to the end and its words are in. An
    // acknowledgment from the reply that called the tool doesn't count, nor a
    // goodbye the candidate cut off: then wait for the next reply (or the timer).
    if (!c || !c.played || speakingRef.current) return;
    // The goodbye's own lines, complete: not an earlier reply's that landed
    // after closing began. If they never come, the closing timer ends the call.
    const items = c.goodbye ? responseItems.current.get(c.goodbye) : undefined;
    if (items?.length && log.linesIn(items)) void finish();
  };

  /** The voice call couldn't start or dropped: hand over what the interview has so far. */
  const fallback = (reason: string, problem: KeyProblem = null) => {
    if (ended.current || disposed.current) return;
    // The goodbye was under way: the interview is over, so score it.
    if (closing.current) {
      void finish({ drain: false });
      return;
    }
    ended.current = true;
    setDropped(true);
    voiceRef.current?.close();
    // No transcript comes after the drop: what was heard of each turn still
    // being transcribed counts as said, under the question and attempt it
    // began in (and is saved with the rest).
    log.keepInterim();
    // A turn no signal could place waits for the candidate before the answers are handed on.
    if (log.unplaced().length) {
      setPhase("ending");
      // What is complete ahead of it is saved meanwhile (the candidate may leave at the prompt).
      void save();
      void log.placed().then(() => handOver(reason, problem));
    } else handOver(reason, problem);
  };

  const handOver = (reason: string, problem: KeyProblem) => {
    const state = callRef.current;
    // Late transcripts land in the log after the move: every question takes the
    // words of its latest attempt that has any, including one whose transcript
    // arrived only after the candidate left it, and the current one (so ending
    // right away still scores it). A question revisited with nothing said yet
    // keeps its earlier answer, as a reload reads it (`answersFromTurns`). What was said on the current
    // question also carries over as the draft below, so it can be edited; a
    // submitted edit replaces it.
    const answers = state.answers.map((a, i) => {
      const text = log.answerText(i);
      return text ? { typed: a?.typed ?? false, text } : undefined;
    });
    // Everything on screen carries over: for the current question what was said
    // and what was typed but not sent; for the others what was typed and not
    // sent (what was said there is in their answers already).
    const drafts: Record<number, string> = {};
    questions.forEach((_, i) => {
      // The current question's answer, an earlier one if this visit has none yet.
      const said = i === state.current ? log.answerText(i) : "";
      const text = [said, typed[i]?.trim()].filter(Boolean).join(" ");
      if (text) drafts[i] = text;
    });
    onFallback({
      state: { ...state, answers },
      startedAt: startedAt.current,
      reason,
      problem,
      key: readOpenAIKey(),
      muted: mutedRef.current,
      typed,
      started: started.current,
      drafts,
      saved: flush(),
      retrySave: flush,
      spoke: log.spoke(),
      boards: questions.map((_, i) => log.board(i)),
    });
  };

  /** Moves the screen on (a new question, or the question again), noting when. */
  const bump = () => {
    moves.current += 1;
    moveTimes.current.push({ at: performance.now(), moves: moves.current });
  };

  /** The moves made by `at` (performance.now()). */
  const movesAt = (at: number) => {
    let made = moves.current;
    for (let i = moveTimes.current.length - 1; i >= 0 && moveTimes.current[i].at > at; i--) {
      made = moveTimes.current[i].moves - 1;
    }
    return made;
  };

  /** Tells the agent something; once the server has it, it knows the screen as it is now. */
  const tell = (message: string, then?: () => void): number | undefined => {
    const at = moves.current;
    // Stamped with the screen it describes: its reply answers that screen.
    return voiceRef.current?.say(
      message,
      () => {
        serverMoves.current = Math.max(serverMoves.current, at);
        then?.();
      },
      at,
    );
  };

  /** A move the agent made itself (a tool call): the server knows of it already. */
  const known = () => {
    serverMoves.current = moves.current;
  };

  /**
   * The visits a turn whose speech spans `span` may have begun in: only those
   * that were (or may yet be) on screen, since one passed over in a batched
   * render never appeared. `visit` is where it goes when there is one.
   */
  const placement = (span: Span) => {
    const visits = shown.current;
    const live = visits.flatMap((v, k) => (v.superseded ? [] : [k]));
    const where = placeTurn(
      span,
      live.map((k) => visits[k].at),
      live.map((k) => visits[k].shownBy ?? Infinity),
    );
    return { ...where, visit: live[where.visit], visits: where.visits.map((i) => live[i]) };
  };

  /**
   * Where in a visit a turn that began at `began` goes: before the `next` visit's
   * marker, and before a typed answer sent after the speech began (its start was
   * reported late, after the typed answer was filed).
   */
  const placeIn = (visit: Visit, next: Visit | undefined, began: number) => {
    const typed = log.typedAfter(visit.attempt, began);
    return typed === undefined ? next?.mark : Math.min(typed, next?.mark ?? Infinity);
  };

  /**
   * Files a turn under the visit on screen when its speech began. The server
   * reports that `audioStartMs` into the call's audio, a clock the screen can
   * only bound (`AudioClock`): a span inside one visit places the turn there
   * (`placeTurn`); when it crosses a move, the candidate is asked which
   * question it answered. A turn from an
   * earlier visit keeps that visit's attempt, so however late it is reported
   * it is saved, and read back, with its own attempt; on screen it goes before
   * the next visit's marker.
   */
  const reserveTurn = (itemId: string, audioStartMs?: number) => {
    const visits = shown.current;
    turnOrigin.current = visits.length ? { itemId, visits: [visits.length - 1], from: performance.now() } : null;
    if (!visits.length) return log.reserve(itemId, callRef.current.current);
    const clock = audioClock.current;
    // Without a place in the audio, the turn began some time after the one
    // before it began and before this report: if a move lies between, the
    // candidate says which question it was for.
    // When the report arrived: the speech began no later.
    const receivedAt = performance.now();
    let span;
    if (audioStartMs === undefined) span = clock.untimedSpan(receivedAt, lastTurnFrom.current);
    else {
      clock.report(receivedAt, audioStartMs);
      span = clock.span(audioStartMs, speechPadding.current, receivedAt);
    }
    lastTurnFrom.current = Math.max(lastTurnFrom.current, span.from);
    // Its place among the attempt's turns: the start of its span. Without a place
    // in the audio nothing dates it but its report: it comes after what was sent before.
    const began = audioStartMs === undefined ? receivedAt : span.from;
    log.began(itemId, began, audioStartMs === undefined ? receivedAt : span.to);
    const placed = placement(span);
    turnOrigin.current = { itemId, visits: placed.visits, from: span.from };
    if (placed.visits.some((k) => visits[k].shownBy === undefined)) {
      provisionalTurns.current.set(itemId, { span, began, visits: placed.visits });
    }
    // Nothing settles which visit the turn began in: the candidate says
    // (one choice per visit, so a question shown twice offers both attempts).
    const before = (k: number) => placeIn(visits[k], visits[k + 1], began);
    if (placed.visits.length > 1) {
      unplacedVisits.current.set(itemId, placed.visits);
      log.reserveUnplaced(
        itemId,
        placed.visits.map((k) => ({
          question: visits[k].question,
          attempt: visits[k].attempt,
          seq: log.slot(before(k)),
        })),
      );
      return;
    }
    const k = placed.visit;
    const at = before(k);
    if (at === undefined) log.reserve(itemId, visits[k].question);
    else log.reserve(itemId, visits[k].question, at, visits[k].attempt);
  };

  /**
   * A visit asked for but passed over before any render showed it: never on
   * screen. Its attempt is withdrawn (the question's earlier answer stands),
   * and turns that might have begun in it are placed again among the visits
   * that were, the candidate's choices with them.
   */
  const supersede = (k: number) => {
    const visits = shown.current;
    visits[k].superseded = true;
    log.retract(visits[k].attempt);
    // Replies filed under it (to its jump's message, say) were spoken while the
    // visit before it was on screen: they go there, and so do lines to come.
    const prev = visits.slice(0, k).findLastIndex((v) => !v.superseded);
    if (prev >= 0) {
      const next = visits.slice(k + 1).find((v) => !v.superseded)?.mark;
      log.moveReplies(visits[k].attempt, {
        question: visits[prev].question,
        attempt: visits[prev].attempt,
        seq: log.slot(next),
      });
      for (const [id, j] of responseVisits.current) if (j === k) responseVisits.current.set(id, prev);
    }
    for (const [itemId, turn] of [...provisionalTurns.current]) {
      if (!turn.visits.includes(k) || placements.current.has(itemId)) continue;
      const placed = placement(turn.span);
      turn.visits = placed.visits;
      const next = (j: number) => visits.slice(j + 1).find((v) => !v.superseded);
      log.refile(
        itemId,
        placed.visits.map((j) => ({
          question: visits[j].question,
          attempt: visits[j].attempt,
          seq: log.slot(placeIn(visits[j], next(j), turn.began)),
        })),
      );
      if (placed.visits.length > 1) unplacedVisits.current.set(itemId, placed.visits);
      else unplacedVisits.current.delete(itemId);
      for (const origin of [turnOrigin.current, ...endedTurns.current]) {
        if (origin?.itemId === itemId) origin.visits = placed.visits;
      }
      // A reply already begun to it waits on the same turn: it learns the new
      // visits too (a retired connection's reply indexes its own visits).
      for (const response of unsettled.current.values()) {
        if (response.retired) continue;
        for (const t of response.turns) if (t.itemId === itemId) t.visits = placed.visits;
      }
    }
    // A turn now placed by itself settles the replies waiting on it.
    settleResponses();
  };
  /** The candidate says which question a turn answered, or leaves it out (`null`). */
  const placeAnswer = (itemId: string, choice: number | null) => {
    const origin = [turnOrigin.current, ...endedTurns.current].find((t) => t?.itemId === itemId);
    const visits = origin?.visits ?? unplacedVisits.current.get(itemId);
    if (visits) placements.current.set(itemId, choice === null ? null : (visits[choice] ?? null));
    if (choice === null) log.leaveOut(itemId);
    else log.place(itemId, choice);
    // The replies to it know now which visit they answer.
    settleResponses();
    rerender();
    saveLeftBehind();
  };

  /** Files a reply's line under the visit the reply answers, before the next visit's marker if there is one. */
  const fileReply = (responseId: string, itemId: string, visits = shown.current) => {
    const k = responseVisits.current.get(responseId);
    if (k !== undefined && k >= 0 && k < visits.length) {
      log.file(itemId, visits[k].question, visits[k + 1]?.mark, visits[k].attempt, "interviewer");
    }
  };

  /** Holds a reply's line, unsaved, among the visits its response may answer, until it settles. */
  const holdReply = (origin: UnsettledResponse, itemId: string) => {
    const visits = shown.current;
    const from = Math.min(origin.latest, ...origin.turns.flatMap((t) => t.visits));
    const choices = visits.slice(Math.max(0, from), origin.latest + 1).map((v, i, all) => ({
      question: v.question,
      attempt: v.attempt,
      seq: log.slot(all[i + 1]?.mark ?? visits[origin.latest + 1]?.mark),
    }));
    if (choices.length) log.reserveUnplaced(itemId, choices, "interviewer");
  };

  /**
   * Works out which visit a response answers once every turn it replies to is
   * placed: the earliest visit among them (a reply to speech begun on an earlier
   * visit answers that visit). Its held lines are filed there and its waiting
   * tool calls go on. `giveUp` (the connection is gone, or the call is over):
   * turns still unplaced say nothing of it, and its tool calls are refused.
   */
  const settleResponse = (id: string, giveUp = false) => {
    const origin = unsettled.current.get(id);
    if (!origin) return;
    // A turn that will never be placed (no words came of it, or the call is
    // over) says nothing of where the reply goes; nor does one left out.
    const resolved = origin.turns.map((t) => {
      if (t.visits.length === 1) return t.visits[0];
      if (placements.current.has(t.itemId)) return placements.current.get(t.itemId) ?? null;
      return giveUp || !log.needsPlacing(t.itemId) ? null : undefined;
    });
    if (resolved.some((v) => v === undefined)) return;
    unsettled.current.delete(id);
    const visits = origin.retired ?? shown.current;
    const known = resolved.filter((v): v is number => typeof v === "number");
    const ended = known.length ? Math.min(...known) : null;
    const earlier = ended !== null && ended < origin.latest ? visits[ended]?.moves : undefined;
    // The server begins a reply from the screen as it last heard of it: a move
    // it hasn't been told of yet doesn't own the reply. A reply to an earlier
    // visit's turn belongs to that visit: its tools and its lines alike.
    const heard = earlier === undefined ? origin.serverMoves : Math.min(earlier, origin.serverMoves);
    // Its tools answer no newer a screen than the speech it replies to: a turn
    // begun before "Ask again" can't move the screen on once the server has the
    // repeat, though the visit is the same.
    // A turn placed in a visit began no earlier than that visit. One left out
    // (or never placed) counts from the earliest it can have begun: nobody says
    // which screen it answered, so its reply can't act on one shown after.
    const turnMoves = origin.turns.map((t, i) => {
      const v = resolved[i];
      return movesAt(typeof v === "number" ? Math.max(t.from, visits[v]?.at ?? t.from) : t.from);
    });
    const toolMoves = Math.min(heard, ...turnMoves);
    if (!giveUp && !origin.retired) responseMoves.current.set(id, toolMoves);
    // Its lines answer the speech: they go with the visit the candidate's turn
    // was placed in, even one the server hadn't heard of when the reply began.
    // A reply to no speech goes with the screen as the server last heard of it.
    let k = Math.min(origin.latest, visits.length - 1);
    if (ended !== null) k = Math.min(ended, k);
    else while (k > 0 && visits[k].moves > heard) k--;
    responseVisits.current.set(id, k);
    for (const itemId of responseItems.current.get(id) ?? []) fileReply(id, itemId, visits);
    origin.waiting.forEach((go) => go());
  };

  /** Settles the responses whose turns are all placed now, or that can't wait any longer (`giveUp`). */
  const settleResponses = (giveUp = false) => {
    for (const id of [...unsettled.current.keys()]) settleResponse(id, giveUp);
  };

  /**
   * A connection let go: its tool calls still waiting are refused. A reply to a
   * turn the candidate hasn't placed yet keeps waiting for them, with the visits
   * that connection saw: its lines are filed where they choose (or, if the call
   * ends first, as best they can be).
   */
  const forgetResponses = () => {
    for (const origin of unsettled.current.values()) {
      origin.retired ??= shown.current;
      origin.waiting.splice(0).forEach((go) => go());
    }
    settleResponses();
    // What a reply still waiting needs to learn where its turns go.
    const waitedOn = new Set([...unsettled.current.values()].flatMap((o) => o.turns.map((t) => t.itemId)));
    for (const map of [placements.current, unplacedVisits.current]) {
      for (const itemId of [...map.keys()]) if (!waitedOn.has(itemId)) map.delete(itemId);
    }
    turnOrigin.current = null;
    endedTurns.current = [];
    provisionalTurns.current.clear();
  };

  /** Moves the screen to a question and records that it was asked: a new attempt at it. */
  const show = (next: CallState) => {
    const from = callRef.current.current;
    if (next.finished || next.current !== from) bump();
    setCallState(next);
    saveLater(from);
    if (!next.finished && next.current !== from) {
      const at = performance.now();
      const mark = log.mark();
      // Provisional until a render shows it: its marker isn't saved before then.
      const attempt = log.asked(next.current, questions[next.current], { provisional: true });
      // The visit before, if no render has shown it yet, never will: this move
      // is rendered together with it (a render isn't left half done between events).
      const k = shown.current.length - 1;
      shown.current.push({ at, question: next.current, mark, attempt, moves: moves.current });
      if (k >= 0 && shown.current[k].shownBy === undefined) supersede(k);
    }
  };

  /**
   * Whether a tool call comes from a response that began before the screen last
   * moved. One that names no response this call has seen begin can't be placed
   * against the screen: it is refused too.
   */
  const isStale = (call?: ToolCall) => {
    if (call?.responseId !== undefined && beforeOpening.current.has(call.responseId)) return true;
    if (call?.responseId !== undefined && mixedReplies.current.has(call.responseId)) return true;
    const at = call?.responseId === undefined ? undefined : responseMoves.current.get(call.responseId);
    return at === undefined || at !== moves.current;
  };

  /** A turn that only asked to move is no answer: it mustn't replace the one given on an earlier visit. */
  const leaveRequestOut = (call?: ToolCall) => {
    const turn = call?.responseId === undefined ? undefined : answeredTurns.current.get(call.responseId);
    if (call?.onlyAsked && turn) log.leaveOut(turn);
    if (turn === undecided.current) undecided.current = null;
  };

  /** The candidate moves on screen, which stops the reply that would tell what their last turn was. */
  const leaveUndecided = () => {
    for (const turn of [undecided.current, turnOrigin.current?.itemId]) if (turn) log.leftUndecided(turn);
    undecided.current = null;
  };

  /** Resolves once the response a tool call came from knows which visit it answers (at once, mostly). */
  const responseSettled = (call?: ToolCall): Promise<void> | null => {
    const origin = call?.responseId === undefined ? undefined : unsettled.current.get(call.responseId);
    // A connection gone: its tool calls are refused (stale), not held.
    return origin && !origin.retired ? new Promise((go) => origin.waiting.push(go)) : null;
  };

  // The tools the agent calls, and what it hears back.
  const handlers: VoiceHandlers = {
    async nextQuestion(reason: MoveReason, call?: ToolCall) {
      if (ended.current || closing.current) return toolResults.over();
      // A reply to a turn the candidate is still placing: decided once they have.
      const settling = responseSettled(call);
      if (settling) {
        await settling;
        return handlersRef.current.nextQuestion(reason, call);
      }
      leaveRequestOut(call);
      const state = callRef.current;
      if (isStale(call)) return toolResults.stale(state.current, questions[state.current], count);
      const from = state.current;
      const next =
        reason === "answered" ? submitAnswer(state, { text: log.answerText(from), typed: false }) : skipQuestion(state);
      show(next);
      known();
      if (next.finished) {
        startClosing();
        return toolResults.over();
      }
      return toolResults.next(next.current, questions[next.current], count);
    },
    async goToQuestion(number: number, call?: ToolCall) {
      if (ended.current || closing.current) return toolResults.over();
      const settling = responseSettled(call);
      if (settling) {
        await settling;
        return handlersRef.current.goToQuestion(number, call);
      }
      leaveRequestOut(call);
      const state = callRef.current;
      if (isStale(call)) return toolResults.stale(state.current, questions[state.current], count);
      const to = number - 1;
      if (!questions[to]) return toolResults.noSuchQuestion(state.current, count);
      if (to === state.current) return toolResults.alreadyThere(to, count);
      const answered = Boolean(log.answerText(to));
      show(goToQuestion(state, to));
      known();
      return toolResults.wentTo(to, questions[to], count, answered);
    },
    async endInterview(call?: ToolCall) {
      if (ended.current || closing.current) return toolResults.ended();
      const settling = responseSettled(call);
      if (settling) {
        await settling;
        return handlersRef.current.endInterview(call);
      }
      const at = callRef.current.current;
      if (isStale(call)) return toolResults.stale(at, questions[at], count);
      saveLater(at);
      startClosing();
      return toolResults.ended();
    },
    async explainingAnswer(call?: ToolCall) {
      if (ended.current || closing.current) return toolResults.over();
      const settling = responseSettled(call);
      if (settling) {
        await settling;
        return handlersRef.current.explainingAnswer(call);
      }
      const at = callRef.current.current;
      if (isStale(call)) return toolResults.stale(at, questions[at], count);
      // Saved before the explanation starts: a reload in the middle of it keeps the record.
      const attempt = log.attemptOf(at);
      const saved = await saveExplanation(
        at,
        attempt,
        () => !ended.current && !closing.current && !isStale(call) && log.attemptOf(at) === attempt,
      );
      if (ended.current || closing.current) return toolResults.over();
      if (isStale(call)) {
        const now = callRef.current.current;
        return toolResults.stale(now, questions[now], count);
      }
      if (saved) return toolResults.explaining();
      const visit = `${at}:${attempt}`;
      const failed = (unsavedExplanations.current.get(visit) ?? 0) + 1;
      unsavedExplanations.current.set(visit, failed);
      return failed < EXPLANATION_SAVES ? toolResults.notRecorded() : toolResults.cannotExplain();
    },
    async showPoint(kind: BoardKind, text: string, call?: ToolCall) {
      if (ended.current || closing.current) return toolResults.over();
      const settling = responseSettled(call);
      if (settling) {
        await settling;
        return handlersRef.current.showPoint(kind, text, call);
      }
      const at = callRef.current.current;
      if (isStale(call)) return toolResults.stale(at, questions[at], count);
      if (kind === "point" && !log.isExplained(at)) return toolResults.notExplaining();
      if (kind === "point" && questions[at].topic === "behavioral" && !starPart(text).part)
        return toolResults.noStarPart();
      if (call && call.responseId === pointFrom.current) return toolResults.onePoint();
      if (!log.putUp(at, kind, text)) return toolResults.badPoint();
      if (call) pointFrom.current = call.responseId;
      rerender();
      // Now, whatever is still being transcribed: a reload in between keeps it. One
      // retry here; after that it goes with the next save, as what is said does.
      void save(at).then((saved) => saved || save(at));
      return toolResults.shown();
    },
  };
  const handlersRef = useRef(handlers);
  const eventsRef = useRef<Partial<VoiceEvents>>({});
  const fallbackRef = useRef(fallback);
  const finishRef = useRef(finish);
  const completeRef = useRef(complete);
  const onFinishRef = useRef(onFinish);
  useEffect(() => {
    handlersRef.current = handlers;
    supersedeRef.current = supersede;
    forgetResponsesRef.current = forgetResponses;
    settleResponsesRef.current = settleResponses;
    fallbackRef.current = fallback;
    finishRef.current = finish;
    completeRef.current = complete;
    onFinishRef.current = onFinish;
    eventsRef.current = {
      history(items) {
        log.observe(items, callRef.current.current);
        // A turn whose transcript came back empty will never be placed: its replies go on.
        settleResponses();
        saveLeftBehind();
        rerender();
        checkClosed();
      },
      agentSpeaking(speaking, interrupted, responseId) {
        speakingRef.current = speaking;
        const c = closing.current;
        if (c?.goodbye && interrupted) c.cut.add(c.goodbye);
        if (c?.reply && interrupted) c.cut.add(c.reply);
        setAgentSpeaking(speaking);
        // Not when it stops: another reply (after a tool call) may be under way by then.
        // Nor when an older reply starts playing: the newer one is still on its way.
        if (speaking) setThinking((reply) => (responseId && reply !== responseId ? reply : undefined));
        checkClosed();
      },
      candidateSpeaking(speaking, audioMs) {
        setCandidateSpeaking(speaking);
        if (speaking) setThinking(undefined);
        // A turn ended: the server's reply to it begins next.
        const turn = turnOrigin.current;
        if (!speaking && turn !== null) {
          endedTurns.current.push(turn);
          // They spoke again before the reply to the turn before showed what that was.
          if (undecided.current) log.leftUndecided(undecided.current);
          undecided.current = turn.itemId;
          turnOrigin.current = null;
        }
        if (audioMs !== undefined) audioClock.current.report(performance.now(), audioMs);
      },
      answerApplied(at) {
        carrying.current = true;
        answerAt.current = at;
        audioClock.current.answered(at);
      },
      // Filed under the question on screen when the speech began.
      candidateTurn(id, audioStartMs) {
        flowing.current = true;
        reserveTurn(id, audioStartMs);
        // Said during the wrap-up: the next reply answers it, not the goodbye.
        const c = closing.current;
        if (c) {
          c.heard = true;
          c.turns += 1;
          c.goodbye = undefined;
          // A reply begun before this turn answered what came before it: not this turn.
          c.reply = undefined;
          c.played = false;
        }
      },
      transcriptFailed(id) {
        log.drop(id);
        settleResponses();
        // The words heard are its text now: the question counts as answered.
        rerender();
        saveLeftBehind();
      },
      candidateDraft(id, text) {
        log.interim(id, text, callRef.current.current);
        rerender();
      },
      responseUnheard(id) {
        setThinking((reply) => (reply === id ? undefined : reply));
      },
      responseStarted(id, requested, afterMessage, stamp, mixed, continuation) {
        setThinking(id);
        if (!opened.current) beforeOpening.current.add(id);
        // One reply for requests from different screens (a typed answer, then a
        // jump): it may answer the earlier one, so it can't move the screen.
        if (mixed) mixedReplies.current.add(id);
        // A reply to a turn begun on an earlier visit answers that visit: its
        // tool calls are stale, whatever the server has heard since. Which visit
        // that is may wait for the candidate to place the turn. A reply the app
        // asked for (to a jump, a skip, a typed answer) answers the app, not the
        // speech: the turns stay for the server's own reply to them. So does
        // the SDK's own continuation after a tool's result.
        const ownReply = !requested && !continuation;
        const turns = ownReply ? endedTurns.current : [];
        if (ownReply) endedTurns.current = [];
        const last = turns.at(-1);
        if (last) answeredTurns.current.set(id, last.itemId);
        unsettled.current.set(id, {
          turns,
          // A reply the app asked for answers the screen it was asked from (its
          // stamp), however far the server has heard since: a typed answer's
          // reply begun after a jump's message was confirmed answers the
          // question it was typed on. The SDK's reply after a tool's result
          // answers the screen that result left, even when a jump is
          // acknowledged before it begins.
          serverMoves: (requested || continuation) && stamp !== undefined ? stamp : serverMoves.current,
          latest: shown.current.length - 1,
          waiting: [],
        });
        settleResponse(id);
        const c = closing.current;
        // Begun before the server knew the interview is over: neither the goodbye nor a reply to watch.
        if (c && !c.confirmed) return;
        if (c?.heard) {
          // The reply to the candidate's speech: the server's own, or one the
          // app asked for once the goodbye's request was said (it has heard
          // them). A reply asked for earlier (to a typed answer) answers that,
          // not the speech: the goodbye isn't asked for when it ends.
          if (!requested || (c.request !== undefined && (afterMessage ?? 0) >= c.request)) c.reply = id;
        } else if (c) {
          // Begun by the server on its own while the app's request for the
          // goodbye is on its way: a reply to speech already in flight. Nor is
          // a reply asked for before that request (to a typed answer).
          if (c.requested && !(requested && (c.request === undefined || (afterMessage ?? 0) >= c.request))) return;
          // After a tool call, the goodbye is the server's own going on: a reply
          // the app asked for earlier (to a typed answer), started first, isn't.
          if (!c.requested && requested) return;
          // One reply for the goodbye's request and an earlier one (a typed
          // answer): it may answer only that. Once it has played, the goodbye
          // is asked for on its own, as after a reply to speech.
          if (mixed) {
            c.heard = true;
            c.reply = id;
            return;
          }
          c.goodbye = id;
          c.played = false;
        }
      },
      responseItem(responseId, itemId) {
        const items = responseItems.current.get(responseId) ?? [];
        responseItems.current.set(responseId, [...items, itemId]);
        // A reply belongs to the visit it began in, however late its line shows
        // up in the history (the screen may move first): it is filed there as
        // soon as its id is known, before the next visit's marker if there is
        // one. Until that visit is known, it is held among the ones it could be.
        const origin = unsettled.current.get(responseId);
        if (origin) holdReply(origin, itemId);
        else fileReply(responseId, itemId);
        checkClosed();
      },
      responseAudioDone(id) {
        if (answeredTurns.current.get(id) === undecided.current) undecided.current = null;
        const c = closing.current;
        if (c?.heard && id === c.reply && !c.cut.has(id)) {
          // The candidate has had their answer: now ask for the goodbye itself.
          c.reply = undefined;
          // Only a reply begun after the server has this request is the goodbye,
          // unless the candidate spoke again meanwhile: then the next reply answers them.
          const turns = c.turns;
          c.requested = true;
          c.request = voiceRef.current?.say(
            appMessages.wrapUp(),
            () => {
              if (closing.current === c && c.turns === turns) c.heard = false;
            },
            moves.current,
          );
          return;
        }
        if (!c || c.heard || id !== c.goodbye || c.cut.has(id)) return;
        c.played = true;
        checkClosed();
      },
      disconnected() {
        fallback("The voice connection dropped.");
      },
      error(error) {
        if (error.fatal) fallback("The voice interviewer ran into a problem.");
      },
    };
  });

  // Connect once (and again if the page is shown again after being hidden).
  useEffect(() => {
    let cancelled = false;
    disposed.current = false;
    // Shown again after the interview ended (or began to) while hidden: carry
    // that on instead of reconnecting.
    if (ended.current) {
      const held = heldResult.current;
      heldResult.current = null;
      if (held) onFinishRef.current(held);
      // A save that failed while hidden: back to "Try again".
      if (unfinished.current) {
        unfinished.current = false;
        void completeRef.current();
      }
      return () => {
        disposed.current = true;
        retrySave.current?.();
      };
    }
    if (closing.current) {
      void finishRef.current({ drain: false });
      return () => {
        disposed.current = true;
        retrySave.current?.();
      };
    }
    if (!startedAt.current) startedAt.current = Date.now();
    document.body.classList.add("in-call");
    const tick = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 500);
    // Stable wrappers: the SDK keeps these, the latest render's logic runs. Only
    // while this connection is the call's: once it is let go (the page hidden or
    // gone), whatever it still reports or asks is ignored, so it can't touch the
    // screen or the connection that replaces it.
    const stableHandlers: VoiceHandlers = {
      nextQuestion: async (reason, call) =>
        cancelled ? toolResults.over() : handlersRef.current.nextQuestion(reason, call),
      endInterview: async (call) => (cancelled ? toolResults.ended() : handlersRef.current.endInterview(call)),
      explainingAnswer: async (call) => (cancelled ? toolResults.over() : handlersRef.current.explainingAnswer(call)),
      goToQuestion: async (number, call) =>
        cancelled ? toolResults.over() : handlersRef.current.goToQuestion(number, call),
      showPoint: async (kind, text, call) =>
        cancelled ? toolResults.over() : handlersRef.current.showPoint(kind, text, call),
      // The screen a tool's result leaves: the SDK's reply after it answers that.
      stamp: () => moves.current,
    };
    const events = () => (cancelled ? {} : eventsRef.current);
    const stableEvents: Partial<VoiceEvents> = {
      history: (items) => events().history?.(items),
      agentSpeaking: (s, interrupted, id) => events().agentSpeaking?.(s, interrupted, id),
      candidateSpeaking: (s, ms) => events().candidateSpeaking?.(s, ms),
      candidateTurn: (id, ms) => events().candidateTurn?.(id, ms),
      answerApplied: (at) => events().answerApplied?.(at),
      transcriptFailed: (id) => events().transcriptFailed?.(id),
      candidateDraft: (id, t) => events().candidateDraft?.(id, t),
      responseStarted: (id, requested, afterMessage, stamp, mixed, continuation) =>
        events().responseStarted?.(id, requested, afterMessage, stamp, mixed, continuation),
      responseUnheard: (id) => events().responseUnheard?.(id),
      responseAudioDone: (id) => events().responseAudioDone?.(id),
      responseItem: (r, i) => events().responseItem?.(r, i),
      disconnected: () => events().disconnected?.(),
      error: (e) => events().error?.(e),
    };
    // An unanswered microphone prompt or a stalled connection must not hang the screen.
    const deadline = setTimeout(() => {
      if (!cancelled) fallbackRef.current("The voice interviewer took too long to connect.");
    }, CONNECT_TIMEOUT_MS);
    (async () => {
      const setup = await api.voiceAgent(session.id, voice);
      if (cancelled || ended.current) return;
      answerAt.current = undefined;
      speechPadding.current = speechPaddingMs(setup.session.audio?.input?.turn_detection);
      connectAt.current = performance.now();
      // The visit and its attempt, and the audio clock, are set up before any
      // audio can flow: speech the server reports while the connection is
      // still coming up belongs to the question on screen, in its attempt.
      audioClock.current = new AudioClock(connectAt.current);
      lastTurnFrom.current = -Infinity;
      flowing.current = false;
      carrying.current = false;
      opened.current = false;
      beforeOpening.current.clear();
      forgetResponsesRef.current();
      {
        const at = callRef.current.current;
        const mark = log.mark();
        // The first connection asks the question on screen (question 1, or where
        // a reloaded interview was), as a new attempt unless it has a saved one
        // to carry on with; a reconnect carries on with the one on screen.
        if (!askedFirst.current) {
          askedFirst.current = true;
          if (!log.hasAttempt(at)) log.asked(at, questions[at]);
        }
        shown.current = [
          {
            at: connectAt.current,
            shownBy: connectAt.current, // on screen already
            question: at,
            mark,
            attempt: log.attemptOf(at),
            moves: moves.current,
          },
        ];
      }
      const voiceSession = connect(setup, stableHandlers, stableEvents);
      voiceRef.current = voiceSession;
      // Muted before a reconnect: the new microphone track starts muted too (before the offer is made).
      if (mutedRef.current) voiceSession.mute(true);
      const connecting = voiceSession.connect();
      opening.current = connecting.catch(() => undefined);
      await connecting;
      clearTimeout(deadline);
      // Ended (or fell back) while connecting: don't leave a call open. While
      // End drains this connection (speech already flowed), End closes it.
      if (cancelled || ended.current) {
        if (cancelled || !draining.current) voiceSession.close();
        return;
      }
      connected.current = true;
      setPhase("live");
      const open = () => {
        if (voiceRef.current === voiceSession) opened.current = true;
      };
      const at = callRef.current.current;
      known(); // a new session: it starts from the screen as it is
      if (started.current) {
        tell(appMessages.resumed(at, questions[at], count), open);
      } else {
        started.current = true;
        tell(appMessages.ready(questions[0], count), open);
      }
    })().catch((error: unknown) => {
      clearTimeout(deadline);
      if (cancelled || ended.current) return;
      const problem = keyProblem(error);
      fallbackRef.current(startFailure(error, problem), problem);
    });
    return () => {
      cancelled = true;
      disposed.current = true;
      // A "Try again" wait would otherwise never end.
      retrySave.current?.();
      connected.current = false;
      flowing.current = false;
      carrying.current = false;
      // Nobody is speaking on the connection that replaces this one until it says so.
      speakingRef.current = false;
      setAgentSpeaking(false);
      setCandidateSpeaking(false);
      setThinking(undefined);
      // The goodbye's fallback timer must not end the interview from a page that's gone.
      if (closing.current) clearTimeout(closing.current.timer);
      clearTimeout(deadline);
      clearInterval(tick);
      document.body.classList.remove("in-call");
      // Shown again, the call waits for its new connection: no control acts until it is up.
      setPhase((p) => (p === "live" ? "connecting" : p));
      const departing = voiceRef.current;
      // Its replies' lines are filed; tool calls waiting on them are refused.
      forgetResponsesRef.current();
      voiceRef.current?.close();
      voiceRef.current = null;
      // Hidden (or gone) mid-call: this connection's turns get no transcript now.
      if (departing && !ended.current) connectionClosedRef.current();
    };
  }, [api, connect, count, log, questions, session.id, voice]);

  const live = phase === "live";
  const voiceSession = voiceRef.current;

  const skip = () => {
    if (!voiceSession || !live) return;
    voiceSession.interrupt();
    const from = callRef.current.current;
    const next = skipQuestion(callRef.current);
    leaveUndecided();
    show(next);
    if (next.finished) {
      // Only a reply begun once the server has this message is the goodbye.
      const c = startClosing({ confirmed: false, requested: true });
      c.request = tell(appMessages.skippedLast(from), () => {
        if (closing.current === c) c.confirmed = true;
      });
    } else {
      tell(appMessages.skipped(from, next.current, questions[next.current], count));
    }
  };

  /**
   * A question's answer as the rail shows it: the words of its latest attempt
   * that has any, as a fallback, End and a reload read them. A question left
   * behind is answered once its words are in, even if they landed after the
   * move (the move only saw what was transcribed by then); one revisited with
   * nothing said again keeps its earlier answer. The one on screen counts once
   * it has been answered, or while an earlier visit's answer stands.
   */
  const answerOf = (state: CallState, i: number): CallState["answers"][number] => {
    const text = log.answerText(i);
    if (!text || (i === state.current && !state.answers[i] && !log.answeredBefore(i))) return undefined;
    return { text, typed: state.answers[i]?.typed ?? false };
  };

  const pick = (index: number) => {
    if (!voiceSession || !live) return;
    voiceSession.interrupt();
    const answered = Boolean(answerOf(callRef.current, index));
    leaveUndecided();
    show(goToQuestion(callRef.current, index));
    tell(appMessages.jumped(index, questions[index], count, answered));
  };

  const askAgain = () => {
    if (!voiceSession || !live) return;
    voiceSession.interrupt();
    // The interrupted reply's tool calls are stale: it must not move on or end
    // while the candidate is asking to hear the question again.
    bump();
    const at = callRef.current.current;
    tell(appMessages.repeat(at, questions[at], count));
  };

  const askForHint = () => {
    if (!voiceSession || !live) return;
    voiceSession.interrupt();
    // As for "Ask again": the interrupted reply must not move on or end meanwhile.
    bump();
    tell(appMessages.hint(callRef.current.current, count));
  };

  const toggleMute = () => {
    // Between connections too: the next one starts muted (or not) as set.
    voiceRef.current?.mute(!muted);
    mutedRef.current = !muted;
    setMuted(!muted);
  };

  /** The candidate types instead: the microphone is muted, so background speech can't answer for them. Unmute still works. */
  const startTyping = () => {
    setTyping(true);
    if (!mutedRef.current) toggleMute();
  };

  const typedText = typed[call.current] ?? "";
  const typedSent = useRef(0);
  const setTypedText = (text: string) => setTyped((all) => ({ ...all, [callRef.current.current]: text }));

  const sendTyped = () => {
    const text = typedText.trim();
    if (!voiceSession || !live || !text) return;
    // Filed now, under the question and attempt on screen: the server's copy may
    // only show up after a jump, or never (a drop), and it is the same answer.
    const itemId = `typed_${++typedSent.current}_${crypto.randomUUID().slice(0, 8)}`;
    log.typed(itemId, call.current, text, performance.now());
    voiceSession.sendText(text, itemId, moves.current);
    setTypedText("");
    rerender();
  };

  const endNow = () => {
    if (connected.current) voiceSession?.interrupt();
    void finish();
  };

  const question = questions[call.current];
  const orbMode: OrbMode =
    phase === "connecting"
      ? "thinking"
      : agentSpeaking
        ? "speaking"
        : candidateSpeaking
          ? "listening"
          : thinking
            ? "thinking"
            : "idle";
  const meta = [topicName(question.topic), question.firm, question.round].filter(Boolean);
  const toPlace = log.unplaced()[0];
  const railCall: CallState = { ...call, answers: call.answers.map((_, i) => answerOf(call, i)) };

  return (
    <section className="call" ref={stageRef} data-state={orbMode} data-voice="agent" aria-label="Mock interview">
      <QuestionRail
        questions={questions}
        call={railCall}
        elapsed={elapsed}
        label={label}
        onPick={pick}
        // No question can be picked unless the call is live: the pick would be ignored.
        disabled={!live}
        disabledTitle={phase === "connecting" ? "Connecting…" : "The interview is ending"}
      />

      <div className="call__stage">
        <div className="call__top">
          <p className="call__eyebrow">
            <span id="ivProgress">
              Question {call.current + 1} of {count}
            </span>
            <span>{meta.map((m) => ` · ${m}`).join("")}</span>
          </p>
          <div className="call__ai">
            <Orb mode={orbMode} onLevel={(l) => stageRef.current?.style.setProperty("--you", l.toFixed(3))} />
            <span className="call__ainame">AI interviewer</span>
          </div>
        </div>

        <div className="call__screen">
          <QuestionText key={question.id} question={question} />
          <Board
            key={`board ${question.id}`}
            points={log.board(call.current)}
            behavioral={question.topic === "behavioral"}
            said={log.candidateText(call.current)}
            onHint={askForHint}
            hintDisabled={!live}
          />
        </div>

        <div className="call__bottom">
          <div className="call__captions">
            {typing ? (
              <div className="call__typedrow">
                <textarea
                  className="call__typed"
                  rows={3}
                  aria-label="Type your answer"
                  placeholder="Type your answer and send it to the interviewer. Write maths in LaTeX, e.g. $E[X] = \mu$."
                  value={typedText}
                  disabled={!live}
                  onChange={(e) => setTypedText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendTyped();
                  }}
                />
              </div>
            ) : null}
          </div>
          {toPlace ? <PlaceAnswer turn={toPlace} quote={phase === "ending"} onPlace={placeAnswer} /> : null}
          {unsaved ? (
            <SaveRetry onRetry={() => retrySave.current?.()} />
          ) : (
            <div className="call__status" aria-live="polite">
              <span className="sweep" key={`${phase}${call.current}${muted}`}>
                {statusMessage(phase, {
                  muted,
                  agent: agentSpeaking,
                  candidate: candidateSpeaking,
                  thinking: thinking !== undefined,
                  placing: Boolean(toPlace),
                  dropped,
                })}
              </span>
            </div>
          )}
          <div className="call__controls">
            <button
              type="button"
              className={`call__mic${muted ? "" : " is-recording"}`}
              title={muted ? "Unmute to answer" : "Mute your microphone"}
              aria-pressed={muted}
              // The microphone still sends during the wrap-up: muting it then
              // doesn't cut the goodbye off.
              disabled={!live && phase !== "closing"}
              onClick={toggleMute}
            >
              <svg className="i i--mic" aria-hidden="true">
                <use href="#i-mic-off" />
              </svg>
              <svg className="i i--stop" aria-hidden="true">
                <use href="#i-mic" />
              </svg>
              <span>{muted ? "Unmute" : "Mute"}</span>
            </button>
            {typing ? (
              <button
                type="button"
                className="btn btn--primary call__submit"
                disabled={!live || !typedText.trim()}
                onClick={sendTyped}
              >
                Send answer <Icon name="arrow-right" />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--ghost btn--sm call__skip"
                disabled={!live}
                onClick={startTyping}
              >
                <Icon name="keyboard" /> Type instead
              </button>
            )}
            <span className="call__spacer" />
            <button type="button" className="btn btn--ghost btn--sm call__skip" disabled={!live} onClick={askAgain}>
              <Icon name="volume" /> Ask again
            </button>
            <button type="button" className="btn btn--ghost btn--sm call__skip" disabled={!live} onClick={skip}>
              <Icon name="skip" /> Skip
            </button>
            <button type="button" className="call__end" disabled={phase === "ending"} onClick={endNow}>
              <Icon name="logout" />
              End interview
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
