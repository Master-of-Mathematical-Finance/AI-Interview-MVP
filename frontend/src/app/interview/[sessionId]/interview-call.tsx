"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { InterviewSummary } from "@/components/interview/interview-summary";
import { Orb, type OrbMode } from "@/components/interview/orb";
import { MathText } from "@/components/math-text";
import { RichText } from "@/components/rich-text";
import { Icon } from "@/components/ui/icons";
import { useToast } from "@/components/ui/toast";
import { topicName, type BankQuestion } from "@/lib/bank";
import {
  interviewApi,
  type Feedback,
  type InterviewApi,
  type InterviewSession,
  type SpeechIntro,
  type Voice,
} from "@/lib/interview/api";
import {
  INTRO_TEXT,
  STAR_PARTS,
  answeredCount,
  formatClock,
  goToQuestion,
  hasMath,
  introFor,
  markFillers,
  plainText,
  questionStatus,
  skipQuestion,
  starCoverage,
  startCall,
  submitAnswer,
  type CallState,
} from "@/lib/interview/call";
import { browserSpeaker, type Speaker } from "@/lib/interview/speaker";
import { browserRecognition, useDictation, type RecognitionConstructor } from "@/lib/interview/use-dictation";

import { callHref } from "../interview-setup";

type Mode = "asking" | "ready" | "listening" | "paused" | "typing";

const STATUS_ARIA = { done: "Answered", skipped: "Skipped", now: "Current question", pending: "Not asked yet" };

function QuestionText({ question }: { question: BankQuestion }) {
  return question.source === "brainteaser" ? (
    <RichText className="call__question" html={question.prompt} />
  ) : (
    <div className="call__question">
      <MathText text={question.prompt} />
    </div>
  );
}

function StarBoard({ text }: { text: string }) {
  const hit = starCoverage(text);
  return (
    <div className="star">
      <div className="star__head">
        <span>Answer with STAR</span>
        <span>about 90 seconds</span>
      </div>
      <ol className="star__grid">
        {STAR_PARTS.map((p) => (
          <li key={p.key} className={`star__part${hit[p.key] ? " is-hit" : ""}`} data-k={p.key}>
            <div className="star__top">
              <b>{p.letter}</b>
              <span>{p.name}</span>
              <em>~{p.seconds}s</em>
            </div>
            <p>{p.hint}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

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
}: {
  session: InterviewSession;
  label: string;
  voice: Voice;
  api: InterviewApi;
  recognition: RecognitionConstructor | null;
  speaker: Speaker;
  onFinish: (result: CallResult) => void;
}) {
  const toast = useToast();
  const questions = session.questions;
  const [call, setCall] = useState<CallState>(() => startCall(questions.length));
  const [mode, setMode] = useState<Mode>(recognition ? "ready" : "typing");
  const [typed, setTyped] = useState(!recognition);
  const [typedText, setTypedText] = useState("");
  const [saving, setSaving] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const callRef = useRef<HTMLElement>(null);
  const token = useRef(0);
  const typedRef = useRef(typed);
  const audioCache = useRef(new Map<string, Blob>());
  const startedAt = useRef(0);
  const finishing = useRef(false);

  const switchToTyping = useCallback(() => {
    typedRef.current = true;
    setTyped(true);
    setMode((m) => (m === "asking" ? m : "typing"));
  }, []);
  const dictation = useDictation(recognition, () => {
    toast("Microphone unavailable. Switched to typing.", "error");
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
    startedAt.current = Date.now();
    document.body.classList.add("in-call");
    const tick = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 500);
    return () => {
      clearInterval(tick);
      document.body.classList.remove("in-call");
      reads.current++;
      speaker.stop();
    };
  }, [speaker]);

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

  // The interviewer opens with the first question.
  useEffect(() => {
    const t = setTimeout(() => void readAloud(0, introFor(0, questions.length)), 0);
    return () => clearTimeout(t);
  }, [readAloud, questions.length]);

  const finish = async (state: CallState) => {
    if (finishing.current) return;
    finishing.current = true;
    token.current++;
    speaker.stop();
    await dictationRef.current.stop();
    const answers: Record<string, string> = {};
    state.answers.forEach((a, i) => {
      if (a) answers[questions[i].id] = a.text;
    });
    onFinish({ answers, seconds: elapsed });
  };

  const advance = async (next: CallState) => {
    token.current++;
    speaker.stop();
    if (dictationRef.current.listening) await dictationRef.current.stop();
    setCall(next);
    if (next.finished) {
      await finish(next);
      return;
    }
    dictationRef.current.reset();
    setTypedText("");
    void readAloud(next.current, introFor(next.current, questions.length));
  };

  const submit = async () => {
    if (saving) return;
    let text = answerText;
    if (!typed && dictation.listening) text = await dictation.stop();
    if (!text) return;
    setSaving(true);
    try {
      await api.saveTurns(session.id, [
        {
          speaker: "interviewer",
          content: plainText(question.title ? `${question.title}. ${question.prompt}` : question.prompt),
          question_id: question.id,
        },
        { speaker: "candidate", content: text, question_id: question.id },
      ]);
    } catch {
      setSaving(false);
      setMode(typed ? "typing" : "paused");
      toast("Couldn't save that answer. Check your connection and try again.", "error");
      return;
    }
    setSaving(false);
    await advance(submitAnswer(call, { text, typed }));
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
    }
    dictation.start();
    setMode("listening");
  };

  const orbMode: OrbMode = saving ? "thinking" : mode === "asking" ? "speaking" : mode === "listening" ? "listening" : "idle";
  const canSubmit = mode !== "asking" && !saving && answerText.length > 0;
  const answered = Boolean(call.answers[call.current]);
  const meta = [topicName(question.topic), question.firm, question.round].filter(Boolean);

  return (
    <section className="call" ref={callRef} data-state={orbMode} aria-label="Mock interview">
      <aside className="call__rail">
        <div className="call__railhead">
          <span>Questions</span>
          <span className="call__count">
            {answeredCount(call)}/{questions.length}
          </span>
        </div>
        <ol className="qlist" aria-label="Questions">
          {questions.map((q, i) => {
            const status = questionStatus(call, i);
            const answer = call.answers[i]?.text.replace(/\s+/g, " ") ?? "";
            const snippet = answer.length > 110 ? `${answer.slice(0, 110)}…` : answer;
            const now = i === call.current;
            return (
              <li
                key={q.id}
                className={`qlist__item is-${status}${status === "done" && now ? " is-now" : ""}`}
                role="button"
                tabIndex={0}
                aria-current={now}
                title={now ? "Current question" : "Go to this question"}
                onClick={() => !now && void advance(goToQuestion(call, i))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  if (!now) void advance(goToQuestion(call, i));
                }}
              >
                <div className="qlist__top">
                  <span className="qlist__n">{String(i + 1).padStart(2, "0")}</span>
                  <span className="qlist__box" role="img" aria-label={STATUS_ARIA[status]}>
                    <svg viewBox="0 0 14 14" aria-hidden="true">
                      <rect x="1" y="1" width="12" height="12" rx="3.5" />
                      {status === "done" ? (
                        <path className="qlist__draw" d="M3.5 7.5 6 10l4.5-5.5" pathLength={1} />
                      ) : null}
                    </svg>
                  </span>
                </div>
                <p className="qlist__q">{plainText(q.title ?? q.prompt)}</p>
                {snippet ? <p className="qlist__a">{snippet}</p> : null}
                {status === "skipped" ? <p className="qlist__a">Skipped</p> : null}
              </li>
            );
          })}
        </ol>
        <div className="call__railfoot">
          <span className="call__meta">
            <span className="call__rec" />
            <span>{formatClock(elapsed)}</span>
          </span>
          <span className="call__meta">{label}</span>
        </div>
      </aside>

      <div className="call__stage">
        <div className="call__top">
          <p className="call__eyebrow">
            <span id="ivProgress">
              Question {call.current + 1} of {questions.length}
            </span>
            <span>{meta.map((m) => ` · ${m}`).join("")}</span>
          </p>
          <div className="call__ai">
            <Orb
              mode={orbMode}
              onLevel={(level) => callRef.current?.style.setProperty("--you", level.toFixed(3))}
            />
            <span className="call__ainame">AI interviewer</span>
          </div>
        </div>

        <div className="call__screen">
          <QuestionText key={question.id} question={question} />
          {question.topic === "behavioral" ? <StarBoard text={answerText} /> : null}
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
                disabled={saving}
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
          <div className="call__status" aria-live="polite">
            <span className="sweep" key={`${mode}${call.current}`}>
              {saving ? "Saving your answer…" : statusMessage(mode, answered)}
            </span>
          </div>
          <div className="call__controls">
            <button
              type="button"
              className={`call__mic${dictation.listening ? " is-recording" : ""}`}
              title={dictation.listening ? "Mute when you're done" : "Unmute and answer"}
              disabled={!recognition || saving}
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
              disabled={saving}
              onClick={() => void readAloud(call.current, "none")}
            >
              <Icon name="volume" /> Read aloud
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm call__skip"
              disabled={saving}
              onClick={() => void advance(skipQuestion(call))}
            >
              <Icon name="skip" /> Skip
            </button>
            <button type="button" className="call__end" disabled={saving} onClick={() => void finish(call)}>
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
  | { kind: "error"; message: string; canRetry: boolean };

/** Latest answer per question from a saved transcript. */
function answersFromTurns(turns: { speaker: string; content: string; question_id: string | null }[]) {
  const answers: Record<string, string> = {};
  for (const t of turns) if (t.speaker === "candidate" && t.question_id) answers[t.question_id] = t.content;
  return answers;
}

/** `/interview/[sessionId]`: the call while the interview is active, then its summary. */
export function InterviewCall({
  sessionId,
  voice,
  api = interviewApi,
  recognition = browserRecognition(),
  speaker,
}: {
  sessionId: string;
  voice: Voice;
  api?: InterviewApi;
  recognition?: RecognitionConstructor | null;
  speaker?: Speaker;
}) {
  const router = useRouter();
  const toast = useToast();
  const voiceOut = useMemo(() => speaker ?? browserSpeaker(), [speaker]);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [label, setLabel] = useState("Mock interview");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [seconds, setSeconds] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);

  const score = useCallback(async () => {
    setPhase({ kind: "scoring" });
    try {
      setPhase({ kind: "summary", feedback: await api.complete(sessionId) });
    } catch {
      setPhase({
        kind: "error",
        message: "We couldn't score your interview just now. Your answers are saved.",
        canRetry: true,
      });
    }
  }, [api, sessionId]);

  useEffect(() => {
    let live = true;
    (async () => {
      const [s, tracks] = await Promise.all([api.session(sessionId), api.tracks().catch(() => [])]);
      if (!live) return;
      setSession(s);
      const track = tracks.find((t) => t.id === s.track_id);
      if (track) setLabel(s.questions.length === 1 ? "Single question" : track.name);
      if (s.status === "active") {
        setPhase({ kind: "call" });
        return;
      }
      setAnswers(answersFromTurns(await api.turns(sessionId)));
      if (!live) return;
      if (s.status === "scored") setPhase({ kind: "summary", feedback: await api.feedback(sessionId) });
      else await score();
    })().catch(() => {
      if (live) setPhase({ kind: "error", message: "We couldn't find that interview.", canRetry: false });
    });
    return () => {
      live = false;
    };
  }, [api, sessionId, score]);

  const onFinish = (result: CallResult) => {
    if (!Object.keys(result.answers).length) {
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

  if (phase.kind === "call" && session) {
    return (
      <div className="iv-session">
        <CallScreen
          session={session}
          label={label}
          voice={voice}
          api={api}
          recognition={recognition}
          speaker={voiceOut}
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
  if (phase.kind === "error") {
    return (
      <div className="iv-summary">
        <div className="card sum-wait" role="alert">
          <p>{phase.message}</p>
          <div className="btns">
            {phase.canRetry ? (
              <button type="button" className="btn btn--primary" onClick={() => void score()}>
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
