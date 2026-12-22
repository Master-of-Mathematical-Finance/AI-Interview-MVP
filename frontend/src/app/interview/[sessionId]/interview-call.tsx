"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { InterviewSummary } from "@/components/interview/interview-summary";
import { Orb, type OrbMode } from "@/components/interview/orb";
import { MathText } from "@/components/math-text";
import { Icon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { topicName } from "@/lib/bank";
import {
  interviewApi,
  type Feedback,
  type InterviewApi,
  type InterviewSession,
  type SpeechIntro,
  type TurnIn,
  type Voice,
} from "@/lib/interview/api";
import {
  INTRO_TEXT,
  goToQuestion,
  hasMath,
  introFor,
  markFillers,
  plainText,
  skipQuestion,
  startCall,
  submitAnswer,
  type CallState,
} from "@/lib/interview/call";
import { keyHref, keyProblem, readOpenAIKey, useOpenAIKey, type KeyProblem } from "@/lib/openai-key";
import { browserSpeaker, type Speaker } from "@/lib/interview/speaker";
import { browserRecognition, useDictation, type RecognitionConstructor } from "@/lib/interview/use-dictation";

import { callHref } from "../interview-setup";
import { Board } from "./board";
import { QuestionRail, QuestionText } from "./call-parts";
import { Hint, useHints, type Hints } from "./hint";
import { SaveRetry } from "./save-retry";
import { Unscored } from "./unscored";
import { VoiceStopped } from "./voice-stopped";
import { SIGNED_OUT, VoiceCallScreen, withDeadline, type Handoff } from "./voice-call";
import { realtimeVoiceSession, voiceCallSupported, type VoiceSessionFactory } from "@/lib/interview/realtime-session";
import { answersFromTurns, boardFromTurns, type BoardPoint } from "@/lib/interview/voice-agent";

type Mode = "asking" | "ready" | "listening" | "paused" | "typing";

function statusMessage(mode: Mode, answered: boolean): React.ReactNode {
  switch (mode) {
    case "asking":
      return (
        <>
          <Icon name="volume" /> Reading the question…
        </>
      );
    case "listening":
      return (
        <>
          <span className="rec" /> Listening… mute when you&apos;re done
        </>
      );
    case "paused":
      return "Muted. Unmute to keep going, or submit your answer.";
    case "typing":
      return (
        <>
          <Icon name="keyboard" /> Type your answer, then submit.
        </>
      );
    default:
      return answered
        ? "You've answered this one. Unmute to answer again, or pick another question."
        : "You're muted. Unmute when you're ready to answer.";
  }
}

export interface CallResult {
  /** Each answer, by question id. */
  answers: Record<string, string>;
  /** The candidate said something, in any attempt (an answer left out by the candidate, or blank, leaves `answers` empty). */
  spoke?: boolean;
  seconds: number;
}

/** The live call: one question at a time, answered out loud or typed. */
export function CallScreen({
  session,
  label,
  voice,
  api,
  recognition,
  speaker,
  onFinish,
  initial,
  startedAt: callStart,
  drafts,
  pending,
  retrySave,
  spoke,
  boards,
  hints,
}: {
  session: InterviewSession;
  label: string;
  voice: Voice;
  api: InterviewApi;
  recognition: RecognitionConstructor | null;
  speaker: Speaker;
  onFinish: (result: CallResult) => void;
  /** Where to pick up, when the live voice call dropped mid-interview. */
  initial?: CallState;
  /** When the interview began (ms), so the clock carries on after a switch. */
  startedAt?: number;
  /** Unsent words from the voice call, by question, to carry on from when the candidate gets there. */
  drafts?: Record<number, string>;
  /** The voice call's saves still in flight; scoring waits for them. Resolves `false` if some failed. */
  pending?: Promise<boolean>;
  /** Tries the voice call's failed saves again; resolves `true` once everything is saved. */
  retrySave?: () => Promise<boolean>;
  /** The candidate spoke in the voice call before it dropped (in any attempt). */
  spoke?: boolean;
  /** What the live interviewer put on each question's board. */
  boards: BoardPoint[][];
  hints: Hints;
}) {
  const toast = useToast();
  const questions = session.questions;
  const [call, setCall] = useState<CallState>(() => initial ?? startCall(questions.length));
  // Unsent words by question: the voice call's, then whatever is left typed on a question when moving away.
  const draftsRef = useRef<Record<number, string>>({ ...drafts });
  const draft = drafts?.[initial?.current ?? 0];
  // A half-finished spoken answer carries on as text the candidate can edit or add to.
  const [mode, setMode] = useState<Mode>(recognition && !draft ? "ready" : "typing");
  const [typed, setTyped] = useState(!recognition || Boolean(draft));
  const [typedText, setTypedText] = useState(draft ?? "");
  const [saving, setSaving] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const callRef = useRef<HTMLElement>(null);
  const token = useRef(0);
  const typedRef = useRef(typed);
  const audioCache = useRef(new Map<string, Blob>());
  const startedAt = useRef(0);
  const finishing = useRef(false);
  // End was pressed: nothing can change the answers any more (scoring waits
  // only for the voice call's saves, so an edit now would never be saved first).
  const [ending, setEnding] = useState(false);
  // An answer is being submitted (from the press, through stopping dictation and saving).
  const submitting = useRef(false);
  // A jump or Skip is waiting for dictation to stop: held from the press, so End
  // or a submission can't run under it (it would move the screen after them).
  const moving = useRef(false);
  const [movingOn, setMovingOn] = useState(false);
  // The submission whose save failed or timed out, which may still land: sent
  // again unchanged (same attempt, same batch id, stored once) before anything
  // is saved after it or scored, so it can't land after a later answer.
  const unsentSubmit = useRef<{
    question: number;
    text: string;
    typed: boolean;
    turns: TurnIn[];
    batchId: string;
  } | null>(null);
  // The voice call's answers couldn't all be saved: scoring waits for "Try again".
  const [unsaved, setUnsaved] = useState(false);
  const retry = useRef<(() => void) | null>(null);
  // The screen is gone: a save in flight may finish, but nothing may score from here.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      // A "Try again" wait would otherwise never end.
      retry.current?.();
    };
  }, []);
  // Whether everything said in the voice call is saved. Nothing saved here may go
  // ahead of it (a reload reads the transcript in order), nor may scoring.
  const voiceSaved = useRef(!pending);
  const voiceSavesIn = async (): Promise<boolean> => {
    if (voiceSaved.current) return true;
    let ok = pending ? await pending : true;
    if (!ok && retrySave) ok = await retrySave();
    voiceSaved.current = ok;
    return ok;
  };

  /** The submission given up on is stored (once), or the save fails again. */
  const unsentIn = async (): Promise<boolean> => {
    const batch = unsentSubmit.current;
    if (!batch) return true;
    try {
      await withDeadline((signal) => api.saveTurns(session.id, batch.turns, { signal, batchId: batch.batchId }));
    } catch {
      return false;
    }
    if (unsentSubmit.current === batch) unsentSubmit.current = null;
    return true;
  };

  const switchToTyping = useCallback(() => {
    typedRef.current = true;
    setTyped(true);
    setMode((m) => (m === "asking" ? m : "typing"));
  }, []);
  // Told once that this browser's speech service is unreachable: Unmute may try again.
  const toldNoVoice = useRef(false);
  const dictation = useDictation(recognition, (error, dictated) => {
    if (error !== "network") toast("Microphone unavailable. Switched to typing.", "error");
    else if (!toldNoVoice.current) {
      toldNoVoice.current = true;
      toast("Voice answers aren't available in this browser. Switched to typing.", "error");
    }
    // What was dictated carries on as text to edit or add to.
    if (dictated) setTypedText((text) => (text.trim() ? `${text.trimEnd()} ${dictated}` : dictated));
    switchToTyping();
  });
  const dictationRef = useRef(dictation);
  useEffect(() => {
    dictationRef.current = dictation;
  });

  const question = questions[call.current];
  const spoken = `${dictation.finalText}${dictation.interim}`.trim();
  const answerText = typed ? typedText.trim() : spoken;

  useEffect(() => {
    const reads = token;
    // Once per call: shown again after being hidden, the call has been going all along.
    startedAt.current = callStart ?? (startedAt.current || Date.now());
    document.body.classList.add("in-call");
    const tick = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 500);
    return () => {
      clearInterval(tick);
      document.body.classList.remove("in-call");
      reads.current++;
      speaker.stop();
    };
  }, [speaker, callStart]);

  const yourTurn = useCallback(() => {
    if (typedRef.current) setMode("typing");
    else setMode(dictationRef.current.finalText ? "paused" : "ready");
  }, []);

  const readAloud = useCallback(
    async (index: number, intro: SpeechIntro) => {
      const q = questions[index];
      const mine = ++token.current;
      if (dictationRef.current.listening) await dictationRef.current.stop();
      if (mine !== token.current) return;
      setMode("asking");
      const key = `${voice}|${intro}|${q.id}`;
      try {
        let audio = audioCache.current.get(key);
        if (!audio) {
          audio = await api.speech(session.id, q.id, voice, intro);
          audioCache.current.set(key, audio);
        }
        if (mine !== token.current) return;
        await speaker.play(audio);
      } catch {
        // No server voice (not configured or offline): use the browser's.
        if (mine !== token.current) return;
        await speaker.say(`${INTRO_TEXT[intro]}${plainText(q.prompt)}`);
      }
      if (mine === token.current) yourTurn();
    },
    [api, questions, session.id, speaker, voice, yourTurn],
  );

  // An ending cut short because the screen was hidden (Next.js keeps a route's
  // state while it is away): it resumes when the screen is shown again.
  const abandoned = useRef<CallState | null>(null);
  // The interviewer opens with the first question (or the one the voice call
  // stopped at), and reads the current one again when the screen is shown again.
  const reading = useRef(initial?.current ?? 0);
  useEffect(() => {
    if (finishing.current || abandoned.current) return;
    const index = reading.current;
    const t = setTimeout(() => void readAloud(index, index ? "none" : introFor(0, questions.length)), 0);
    return () => clearTimeout(t);
  }, [readAloud, questions.length]);

  const finish = async (requested: CallState) => {
    if (finishing.current || submitting.current || moving.current) return;
    finishing.current = true;
    // An answer whose save was given up on is stored before scoring (below),
    // and is the latest to its question (every later submission waited for
    // it): it is graded, so it is in the result, and in the state kept if the
    // screen is left meanwhile.
    const givenUp = unsentSubmit.current;
    const state = givenUp
      ? {
          ...requested,
          answers: requested.answers.with(givenUp.question, { text: givenUp.text, typed: givenUp.typed }),
        }
      : requested;
    setEnding(true);
    token.current++;
    speaker.stop();
    await dictationRef.current.stop();
    // Hidden or left while waiting: nothing is scored from a screen that is away.
    // If it is shown again, the ending resumes there.
    const away = () => {
      finishing.current = false;
      setEnding(false);
      abandoned.current = state;
      setUnsaved(false);
    };
    // Scoring reads the saved transcript: everything must be in first (an
    // answer whose save was given up on, too: it may land yet).
    while (!(await voiceSavesIn()) || !(await unsentIn())) {
      if (gone.current) return away();
      setUnsaved(true);
      await new Promise<void>((resolve) => (retry.current = resolve));
      retry.current = null;
      if (gone.current) return away();
      setUnsaved(false);
    }
    // Left the page while the saves were in flight: they are in, but nothing is scored.
    if (gone.current) return away();
    const answers: Record<string, string> = {};
    state.answers.forEach((a, i) => {
      if (a) answers[questions[i].id] = a.text;
    });
    onFinish({ answers, spoke, seconds: elapsed });
  };

  const finishRef = useRef(finish);
  useEffect(() => {
    finishRef.current = finish;
  });
  // Shown again after an ending was cut short: it goes on (End was pressed).
  useEffect(() => {
    const state = abandoned.current;
    if (!state) return;
    abandoned.current = null;
    void finishRef.current(state);
  }, []);

  /** Leaves the question on screen for another (a jump or Skip): what was typed there and not sent waits for the candidate's return. */
  const leave = (next: CallState) => {
    if (finishing.current || submitting.current || moving.current) return;
    if (typed && typedText.trim()) draftsRef.current[call.current] = typedText;
    else delete draftsRef.current[call.current];
    void advance(next);
  };

  const advance = async (next: CallState) => {
    // Ending, or an answer being submitted: the answers stay as they are.
    if (finishing.current || submitting.current || moving.current) return;
    token.current++;
    speaker.stop();
    if (dictationRef.current.listening) {
      moving.current = true;
      setMovingOn(true);
      try {
        await dictationRef.current.stop();
      } finally {
        moving.current = false;
        setMovingOn(false);
      }
      if (finishing.current || submitting.current) return;
    }
    setCall(next);
    reading.current = next.current;
    if (next.finished) {
      await finish(next);
      return;
    }
    dictationRef.current.reset();
    // Words left unsent on this question earlier carry on, as text to edit.
    const kept = draftsRef.current[next.current];
    if (kept) {
      typedRef.current = true;
      setTyped(true);
    }
    setTypedText(kept ?? "");
    // Hidden meanwhile (a save finished while the screen was away): the next
    // question is read when the screen is shown again (`reading`), not now.
    if (gone.current) return;
    void readAloud(next.current, introFor(next.current, questions.length));
  };

  const submit = async () => {
    if (submitting.current || finishing.current || moving.current) return;
    // Held from the first moment (stopping dictation takes a while): End, a
    // jump or Skip can't run until this answer is saved or given up.
    submitting.current = true;
    setSaving(true);
    let text = answerText;
    if (!typed && dictation.listening) text = await dictation.stop();
    if (!text) {
      submitting.current = false;
      setSaving(false);
      return;
    }
    // The call as this answer moves it on from: with an earlier answer the
    // save stored on the way, if it did.
    let from = call;
    try {
      // After a drop, the voice call's saves go first: an older turn arriving
      // after this one would put the old answer back on a reload.
      if (!(await voiceSavesIn())) throw new Error("The voice call's answers aren't saved yet.");
      // The question asked again and its answer, as a new attempt of their own:
      // it replaces every earlier attempt at the question (one carried over from
      // the voice call included), and says so explicitly to whoever reads the
      // transcript (`answersFromTurns`, scoring). A save that failed or timed
      // out may have landed: the same answer is sent again as it was, under
      // the same batch id, so it is stored once. A different one goes after
      // it, once it is surely stored: it could otherwise land later, and its
      // attempt would replace this one.
      let batch = unsentSubmit.current;
      if (batch && (batch.question !== call.current || batch.text !== text)) {
        if (!(await unsentIn())) throw new Error("An earlier answer isn't saved yet.");
        // Stored now, and the latest to its question: it is the answer there,
        // on the rail and in the summary, as the transcript reads.
        from = { ...from, answers: from.answers.with(batch.question, { text: batch.text, typed: batch.typed }) };
        setCall(from);
        batch = null;
      }
      if (!batch) {
        const attempt = crypto.randomUUID();
        batch = {
          question: call.current,
          text,
          typed,
          batchId: crypto.randomUUID(),
          turns: [
            {
              speaker: "interviewer",
              content: plainText(question.title ? `${question.title}. ${question.prompt}` : question.prompt),
              question_id: question.id,
              attempt_id: attempt,
              kind: "marker",
            },
            { speaker: "candidate", content: text, question_id: question.id, attempt_id: attempt, kind: "line" },
          ],
        };
        unsentSubmit.current = batch;
      }
      const sending = batch;
      await withDeadline((signal) => api.saveTurns(session.id, sending.turns, { signal, batchId: sending.batchId }));
      unsentSubmit.current = null;
    } catch {
      submitting.current = false;
      setSaving(false);
      setMode(typed ? "typing" : "paused");
      toast("Couldn't save that answer. Check your connection and try again.", "error");
      return;
    }
    submitting.current = false;
    setSaving(false);
    delete draftsRef.current[call.current];
    await advance(submitAnswer(from, { text, typed }));
  };

  const toggleMic = async () => {
    if (dictation.listening) {
      await dictation.stop();
      setMode("paused");
      return;
    }
    token.current++;
    speaker.stop();
    if (typed) {
      typedRef.current = false;
      setTyped(false);
      // The words in the box are part of the answer: dictation goes on from them.
      setTypedText("");
    }
    dictation.start(typed ? typedText : "");
    setMode("listening");
  };

  // Saving an answer, or ending: the controls that change the answers wait.
  const busy = saving || ending || movingOn;
  const orbMode: OrbMode = saving
    ? "thinking"
    : mode === "asking"
      ? "speaking"
      : mode === "listening"
        ? "listening"
        : "idle";
  const canSubmit = mode !== "asking" && !busy && answerText.length > 0;
  const answered = Boolean(call.answers[call.current]);
  const meta = [topicName(question.topic), question.firm, question.round].filter(Boolean);

  return (
    <section className="call" ref={callRef} data-state={orbMode} aria-label="Mock interview">
      <QuestionRail
        questions={questions}
        call={call}
        elapsed={elapsed}
        label={label}
        answerText={(i) => call.answers[i]?.text ?? ""}
        disabled={busy}
        onPick={(i) => leave(goToQuestion(call, i))}
      />

      <div className="call__stage">
        <div className="call__top">
          <p className="call__eyebrow">
            <span id="ivProgress">
              Question {call.current + 1} of {questions.length}
            </span>
            <span>{meta.map((m) => ` · ${m}`).join("")}</span>
          </p>
          <div className="call__ai">
            <Orb mode={orbMode} onLevel={(level) => callRef.current?.style.setProperty("--you", level.toFixed(3))} />
            <span className="call__ainame">AI interviewer</span>
          </div>
        </div>

        <div className="call__screen">
          <QuestionText key={question.id} question={question} />
          <Hint
            key={`hint ${question.id}`}
            hints={hints}
            questionId={question.id}
            speaking={dictation.speaking}
            answer={`${typedText}${dictation.finalText}${dictation.interim}`}
            disabled={busy}
          />
          {question.topic === "behavioral" || boards[call.current].length ? (
            <Board
              key={`board ${question.id}`}
              points={boards[call.current]}
              behavioral={question.topic === "behavioral"}
              said={answerText}
            />
          ) : null}
        </div>

        <div className="call__bottom">
          <div className="call__captions">
            {!typed && spoken ? (
              <div className="call__caption" aria-label="Your answer so far">
                {markFillers(dictation.finalText).map((part, i) =>
                  part.filler ? <mark key={i}>{part.text}</mark> : part.text,
                )}
                {dictation.interim ? <span className="interim">{dictation.interim}</span> : null}
              </div>
            ) : null}
            {typed ? (
              <textarea
                className="call__typed"
                rows={3}
                aria-label="Your answer"
                placeholder={
                  recognition
                    ? "Type your answer here. Write maths in LaTeX, e.g. $E[X] = \\mu$."
                    : "Voice isn't available, so type your answer here. Write maths in LaTeX, e.g. $E[X] = \\mu$."
                }
                value={typedText}
                disabled={busy}
                onChange={(e) => {
                  setTypedText(e.target.value);
                  if (mode === "ready" || mode === "paused") setMode("typing");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSubmit) void submit();
                }}
              />
            ) : null}
            {typed && hasMath(typedText) ? (
              <div className="iv-preview">
                <span className="iv-preview__label">Preview</span>
                <div>
                  {typedText.split("\n").map((line, i) => (
                    <div key={i}>
                      <MathText text={line} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          {unsaved ? (
            <SaveRetry onRetry={() => retry.current?.()} />
          ) : (
            <div className="call__status" aria-live="polite">
              <span className="sweep" key={`${mode}${call.current}`}>
                {saving ? "Saving your answer…" : statusMessage(mode, answered)}
              </span>
            </div>
          )}
          <div className="call__controls">
            <button
              type="button"
              className={`call__mic${dictation.listening ? " is-recording" : ""}`}
              title={dictation.listening ? "Mute when you're done" : "Unmute and answer"}
              disabled={!recognition || busy}
              onClick={() => void toggleMic()}
            >
              <svg className="i i--mic" aria-hidden="true">
                <use href="#i-mic-off" />
              </svg>
              <svg className="i i--stop" aria-hidden="true">
                <use href="#i-mic" />
              </svg>
              <span>{dictation.listening ? "Mute" : "Unmute"}</span>
            </button>
            <button
              type="button"
              className="btn btn--primary call__submit"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              Submit answer <Icon name="arrow-right" />
            </button>
            <span className="call__spacer" />
            <button
              type="button"
              className="btn btn--ghost btn--sm call__skip"
              disabled={busy}
              onClick={() => void readAloud(call.current, "none")}
            >
              <Icon name="volume" /> Read aloud
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm call__skip"
              disabled={busy}
              onClick={() => leave(skipQuestion(call))}
            >
              <Icon name="skip" /> Skip
            </button>
            <button type="button" className="call__end" disabled={busy} onClick={() => void finish(call)}>
              <Icon name="logout" />
              End interview
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

type Phase =
  | { kind: "loading" }
  | { kind: "call" }
  | { kind: "scoring" }
  | { kind: "summary"; feedback: Feedback }
  | { kind: "unscored"; problem: KeyProblem; key: string | null }
  | { kind: "error"; message: string; canRetry: boolean };

/** `/interview/[sessionId]`: the call while the interview is active, then its summary. */
/** Where a reloaded interview picks up in the read-aloud call: its saved answers, on the first question with none. */
function resumedState(turns: TurnIn[], questions: InterviewSession["questions"]): CallState | undefined {
  const saved = answersFromTurns(turns, questions);
  if (!Object.keys(saved).length) return undefined;
  const answers = questions.map((q) => (saved[q.id] ? { text: saved[q.id], typed: false } : undefined));
  const open = answers.findIndex((a) => !a);
  const current = open === -1 ? questions.length - 1 : open;
  const seen = [...new Set([...answers.flatMap((a, i) => (a ? [i] : [])), current])];
  return { current, answers, seen, finished: false };
}

export function InterviewCall({
  sessionId,
  voice,
  api = interviewApi,
  recognition = browserRecognition(),
  speaker,
  voiceSession,
}: {
  sessionId: string;
  voice: Voice;
  api?: InterviewApi;
  recognition?: RecognitionConstructor | null;
  speaker?: Speaker;
  /** The live voice agent; `null` uses the read-aloud call. Defaults to OpenAI's, where the browser supports it. */
  voiceSession?: VoiceSessionFactory | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const key = useOpenAIKey();
  const hints = useHints(api, sessionId);
  const voiceOut = useMemo(() => speaker ?? browserSpeaker(), [speaker]);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [label, setLabel] = useState("Mock interview");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  // Bumped by "Try again" after the saved answers couldn't be loaded: loads again.
  const [loads, setLoads] = useState(0);
  // The load that completed (by `loads`): shown again after being hidden, the
  // page keeps the call it has rather than loading (and starting) another.
  const loaded = useRef<number | null>(null);
  // Set once the interview is being scored: a load still in flight can't take
  // the page back to the call.
  const scoring = useRef(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  /** What an active interview had saved when this page loaded. */
  const [saved, setSaved] = useState<TurnIn[]>([]);
  // The voice call that couldn't start or dropped, while the candidate chooses how to carry on.
  const [stopped, setStopped] = useState<Handoff | null>(null);
  /** Set when they chose the read-aloud call instead. */
  const [classic, setClassic] = useState<Handoff | null>(null);
  /** Set when they chose to try the voice call again. */
  const [resume, setResume] = useState<Handoff>();
  const [reconnecting, setReconnecting] = useState(false);
  const agent = useMemo(
    () => (voiceSession !== undefined ? voiceSession : voiceCallSupported() ? realtimeVoiceSession : null),
    [voiceSession],
  );

  const score = useCallback(async () => {
    scoring.current = true;
    setPhase({ kind: "scoring" });
    const sent = readOpenAIKey(); // the one a rejection is about, if it is replaced meanwhile
    try {
      setPhase({ kind: "summary", feedback: await api.complete(sessionId) });
    } catch (error) {
      setPhase({ kind: "unscored", problem: keyProblem(error), key: sent });
    }
  }, [api, sessionId]);

  useEffect(() => {
    if (loaded.current === loads) return;
    let live = true;
    (async () => {
      const [s, tracks] = await Promise.all([api.session(sessionId), api.tracks().catch(() => [])]);
      if (!live || scoring.current) return;
      setSession(s);
      const track = tracks.find((t) => t.id === s.track_id);
      if (track) setLabel(s.questions.length === 1 ? "Single question" : track.name);
      if (s.status === "active") {
        // Reloaded mid-interview: the call carries on from what was saved, so a
        // question already answered keeps its answer and End still scores it.
        // Neither call screen can start without them: a load that fails or
        // stalls offers "Try again", and the interview stays open.
        let turns: TurnIn[];
        try {
          turns = await withDeadline((signal) => api.turns(sessionId, signal));
        } catch {
          if (live)
            setPhase({
              kind: "error",
              message: "We couldn't load your saved answers just now. Your interview is still open.",
              canRetry: true,
            });
          return;
        }
        if (!live || scoring.current) return;
        loaded.current = loads;
        setSaved(turns);
        setPhase({ kind: "call" });
        return;
      }
      setAnswers(answersFromTurns(await api.turns(sessionId), s.questions));
      if (!live || scoring.current) return;
      loaded.current = loads;
      if (s.status === "scored") setPhase({ kind: "summary", feedback: await api.feedback(sessionId) });
      else await score();
    })().catch(() => {
      if (live) setPhase({ kind: "error", message: "We couldn't find that interview.", canRetry: false });
    });
    return () => {
      live = false;
    };
  }, [api, sessionId, score, loads]);

  const onFinish = (result: CallResult) => {
    if (!Object.keys(result.answers).length && !result.spoke) {
      router.replace("/interview");
      return;
    }
    setAnswers(result.answers);
    setSeconds(result.seconds);
    void score();
  };

  const retry = async () => {
    if (!session) return;
    setRetrying(true);
    try {
      const next = await api.createSession({ trackId: session.track_id, questionIds: session.question_ids });
      router.push(callHref(next.id, voice));
    } catch {
      setRetrying(false);
      toast("Couldn't start the interview. Check your connection and try again.", "error");
    }
  };

  /** A new voice call, from what the last one saved: as a reload would, but where the candidate was. */
  const retryVoice = async (last: Handoff) => {
    setReconnecting(true);
    try {
      const kept = (await last.saved) || (await last.retrySave());
      const turns = await withDeadline((signal) => api.turns(sessionId, signal)); // says if the student is signed out
      if (!kept) throw new Error("Some answers aren't saved yet.");
      setSaved(turns);
      setResume(last);
      setStopped(null);
    } catch (error) {
      const signedOut = error instanceof ApiError && error.status === 401;
      toast(signedOut ? SIGNED_OUT : "Couldn't reconnect. Check your connection and try again.", "error");
    }
    setReconnecting(false);
  };

  if (phase.kind === "call" && stopped) {
    const newKey = stopped.problem !== null && key !== null && key !== stopped.key;
    return (
      <div className="iv-summary">
        <VoiceStopped
          reason={newKey ? "You've entered a new key. Try again to talk to the live interviewer." : stopped.reason}
          keyHref={stopped.problem && !newKey ? keyHref(sessionId, voice) : null}
          busy={reconnecting}
          onRetry={() => void retryVoice(stopped)}
          onContinue={() => {
            setClassic(stopped);
            setStopped(null);
          }}
        />
      </div>
    );
  }
  if (phase.kind === "call" && session && agent && !classic) {
    return (
      <div className="iv-session">
        <VoiceCallScreen
          session={session}
          label={label}
          voice={voice}
          api={api}
          connect={agent}
          saved={saved}
          resume={resume}
          onFinish={onFinish}
          onFallback={setStopped}
        />
      </div>
    );
  }
  if (phase.kind === "call" && session) {
    return (
      <div className="iv-session">
        <CallScreen
          initial={classic?.state ?? (session ? resumedState(saved, session.questions) : undefined)}
          startedAt={classic?.startedAt}
          drafts={classic?.drafts}
          pending={classic?.saved}
          retrySave={classic?.retrySave}
          // Reloaded straight into the read-aloud call: anything the candidate
          // said before counts, though a revisit left its latest attempt empty.
          spoke={classic ? classic.spoke : saved.some((t) => t.speaker === "candidate" && t.content.trim() !== "")}
          session={session}
          label={label}
          voice={voice}
          api={api}
          recognition={recognition}
          speaker={voiceOut}
          boards={classic?.boards ?? session.questions.map((q) => boardFromTurns(saved, q.id))}
          hints={hints}
          onFinish={onFinish}
        />
      </div>
    );
  }
  if (phase.kind === "summary" && session) {
    return (
      <div className="iv-summary">
        <InterviewSummary
          feedback={phase.feedback}
          questions={session.questions}
          answers={answers}
          label={label}
          seconds={seconds}
          busy={retrying}
          onRetry={() => void retry()}
          onNew={() => router.push("/interview")}
        />
      </div>
    );
  }
  if (phase.kind === "unscored" && session) {
    return (
      <div className="iv-summary">
        <Unscored
          // Back with another key: what was wrong with the last one is past.
          problem={key === null || key === phase.key ? phase.problem : null}
          questions={session.questions}
          answers={answers}
          keyHref={keyHref(sessionId, voice)}
          onRetry={() => void score()}
          onNew={() => router.push("/interview")}
        />
      </div>
    );
  }
  if (phase.kind === "error") {
    return (
      <div className="iv-summary">
        <div className="card sum-wait" role="alert">
          <p>{phase.message}</p>
          <div className="btns">
            {phase.canRetry ? (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => {
                  setPhase({ kind: "loading" });
                  setLoads((n) => n + 1);
                }}
              >
                Try again
              </button>
            ) : null}
            <button type="button" className="btn btn--ghost" onClick={() => router.push("/interview")}>
              New interview
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="iv-summary">
      <div className="card sum-wait">
        <div className="spinner" />
        <p className="sweep-shimmer">{phase.kind === "scoring" ? "Scoring your answers…" : "Getting ready…"}</p>
      </div>
    </div>
  );
}
