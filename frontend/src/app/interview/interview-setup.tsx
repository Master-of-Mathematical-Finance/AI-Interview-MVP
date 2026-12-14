"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Icon } from "@/components/ui/icons";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { MIXED, TOPICS, type BankTrack } from "@/lib/bank";
import {
  MAX_QUESTIONS,
  DEFAULT_VOICE,
  RECOMMENDED_VOICES,
  VOICES,
  interviewApi,
  type InterviewApi,
  type ProgressPoint,
  type Voice,
} from "@/lib/interview/api";
import { estimateMinutes, scoreClass } from "@/lib/interview/call";
import { voiceCallSupported } from "@/lib/interview/realtime-session";
import { browserRecognition } from "@/lib/interview/use-dictation";

const QUICK_PICKS = [3, 5, 8, 10];
const VOICE_OPTIONS = VOICES.map((v) => ({
  value: v,
  label: `${v[0].toUpperCase()}${v.slice(1)}${RECOMMENDED_VOICES.includes(v) ? " (recommended)" : ""}`,
}));
const SETUP_TOPICS = [MIXED, ...TOPICS];

export const callHref = (sessionId: string, voice: Voice) =>
  `/interview/${sessionId}?voice=${encodeURIComponent(voice)}`;

type Support = { speech: boolean; mic: boolean };
const noSubscribe = () => () => {};
let supportSnapshot: Support | null = null;
function readSupport(): Support {
  supportSnapshot ??= {
    // The live voice interviewer needs WebRTC and a mic; the read-aloud call needs speech recognition.
    speech: voiceCallSupported() || Boolean(browserRecognition()),
    mic: Boolean(navigator.mediaDevices?.getUserMedia),
  };
  return supportSnapshot;
}

/** Mic and transcription readiness; only mentions the browser when something is missing. */
function SupportChecks() {
  const support = useSyncExternalStore(noSubscribe, readSupport, () => null);
  if (!support) return <ul className="setup__checks" />;
  const issues = [
    !support.speech && "Voice answers need a browser with microphone access (Chrome, Edge, Safari or Firefox), so you'll type instead",
    support.speech && !support.mic && "Allow microphone access when your browser asks",
  ].filter((x): x is string => Boolean(x));
  return (
    <ul className="setup__checks">
      {issues.length ? (
        issues.map((text) => (
          <li key={text} className="is-warn">
            <Icon name="x" /> {text}
          </li>
        ))
      ) : (
        <li>
          <Icon name="check" /> Mic and transcription ready
        </li>
      )}
    </ul>
  );
}

const shortDate = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric" });

function RecentInterviews({ sessions }: { sessions: ProgressPoint[] }) {
  const recent = sessions.toSorted((a, b) => b.started_at.localeCompare(a.started_at)).slice(0, 4);
  if (!recent.length) return null;
  return (
    <section className="setup-history" aria-labelledby="setup-history-title">
      <h3 className="setup__h" id="setup-history-title">
        Recent interviews
      </h3>
      <ul className="setup-history__list">
        {recent.map((s) => {
          const n = s.answered_count || s.question_count;
          return (
            <li key={s.session_id}>
              <span className={`score-badge ${scoreClass(s.overall_score)}`}>{s.overall_score.toFixed(1)}</span>
              <span>{s.track_name}</span>
              <small>
                {shortDate.format(new Date(s.started_at))} · {n} question{n === 1 ? "" : "s"}
              </small>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Starts a one-question interview for `?practise=<question id>`, from the question pages. */
function usePractise(api: InterviewApi, tracks: BankTrack[] | null, voice: Voice) {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const practise = params.get("practise");
  const started = useRef<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!practise || !tracks || started.current === practise) return;
    started.current = practise;
    (async () => {
      const question = await api.question(practise);
      const track = question && tracks.find((t) => t.slug === question.topic);
      if (!question || !track) throw new Error("That question isn't available for a mock interview.");
      const session = await api.createSession({ trackId: track.id, questionIds: [question.id] });
      router.replace(callHref(session.id, voice));
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Couldn't start the interview.";
      setFailed(practise);
      toast(message, "error");
      router.replace("/interview");
    });
  }, [api, practise, tracks, voice, router, toast]);

  return Boolean(practise) && failed !== practise;
}

/** Pick a topic, how many questions and a voice, then start. */
export function InterviewSetup({ api = interviewApi }: { api?: InterviewApi }) {
  const router = useRouter();
  const toast = useToast();
  const [tracks, setTracks] = useState<BankTrack[] | null>(null);
  const [history, setHistory] = useState<ProgressPoint[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [topic, setTopic] = useState(MIXED.id);
  const [length, setLength] = useState(3);
  const [draft, setDraft] = useState<string | null>(null);
  const [voice, setVoice] = useState<Voice>(DEFAULT_VOICE);
  const [starting, setStarting] = useState(false);
  const practising = usePractise(api, tracks, voice);
  // Next.js keeps this route's state while another page is shown. Clear the
  // in-flight flag when the view is hidden so Start works when the student returns.
  useEffect(() => () => setStarting(false), []);

  useEffect(() => {
    let live = true;
    api
      .tracks()
      .then((t) => live && setTracks(t))
      .catch(() => live && setLoadError(true));
    api
      .progress()
      .then((p) => live && setHistory(p.sessions))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);

  const trackFor = (id: string) => tracks?.find((t) => t.slug === id) ?? null;
  const count = (id: string) => trackFor(id)?.question_count ?? 0;
  const track = trackFor(topic);
  const max = Math.max(1, Math.min(MAX_QUESTIONS, track?.question_count ?? MAX_QUESTIONS));
  const n = Math.max(1, Math.min(max, length));
  const commit = (value: number) => {
    setLength(Math.max(1, Math.min(max, Math.round(value) || 1)));
    setDraft(null);
  };

  const start = async () => {
    if (!track || !track.question_count) {
      toast("No questions match these settings yet", "error");
      return;
    }
    setStarting(true);
    try {
      const session = await api.createSession({ trackId: track.id, questionCount: n });
      router.push(callHref(session.id, voice));
    } catch {
      setStarting(false);
      toast("Couldn't start the interview. Check your connection and try again.", "error");
    }
  };

  if (practising) {
    return (
      <div className="card sum-wait">
        <div className="spinner" />
        <p className="sweep-shimmer">Starting your interview…</p>
      </div>
    );
  }

  return (
    <div className="iv-setup">
      <div className="setup">
        <div className="setup__form">
          <section className="setup__sec">
            <h3 className="setup__h" id="setup-topic">
              What do you want to practise?
            </h3>
            <div className="topic-grid" role="radiogroup" aria-labelledby="setup-topic">
              {SETUP_TOPICS.map((t) => {
                const on = t.id === topic;
                const c = count(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`topic-opt${on ? " is-active" : ""}`}
                    data-topic={t.id === MIXED.id ? "all" : t.id}
                    role="radio"
                    aria-checked={on}
                    onClick={() => setTopic(t.id)}
                  >
                    <Icon name={t.icon} />
                    <span className="topic-opt__name">{t.name}</span>
                    <span className="topic-opt__n" title={`${c} questions`}>
                      {tracks ? c : ""}
                    </span>
                    <span className="topic-opt__blurb">{t.blurb}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="setup__sec setup__row">
            <div>
              <h3 className="setup__h">How many questions?</h3>
              <div className="qcount">
                <div className="stepper">
                  <button
                    type="button"
                    aria-label="Fewer questions"
                    disabled={n <= 1}
                    onClick={() => commit(n - 1)}
                  >
                    &minus;
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={max}
                    value={draft ?? n}
                    inputMode="numeric"
                    aria-label="Number of questions"
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => draft != null && commit(parseInt(draft, 10))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && draft != null) commit(parseInt(draft, 10));
                    }}
                  />
                  <button
                    type="button"
                    aria-label="More questions"
                    disabled={n >= max}
                    onClick={() => commit(n + 1)}
                  >
                    +
                  </button>
                </div>
                <div className="segmented" role="group" aria-label="Quick picks">
                  {QUICK_PICKS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={v === n ? "is-active" : undefined}
                      aria-pressed={v === n}
                      disabled={v > max}
                      onClick={() => commit(v)}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="setup__voice">
              <h3 className="setup__h">Interviewer voice</h3>
              <Select value={voice} options={VOICE_OPTIONS} onChange={setVoice} label="Interviewer voice" />
            </div>
          </section>

          <div className="setup__go">
            <button
              type="button"
              className="btn btn--primary btn--lg"
              onClick={start}
              disabled={starting || !tracks}
            >
              <Icon name="mic" /> {starting ? "Starting…" : "Start interview"}
            </button>
            <div className="setup__meta">
              <p className="setup__estimate">
                {loadError ? (
                  "Couldn't load the question bank. Refresh to try again."
                ) : track?.question_count ? (
                  <>
                    <Icon name="clock" /> About <b>{estimateMinutes(n, topic)} minutes</b>
                  </>
                ) : tracks ? (
                  "No questions match these settings yet"
                ) : null}
              </p>
              <SupportChecks />
            </div>
          </div>
          <p className="setup__fine">
            <span>
              The interview runs on OpenAI&apos;s realtime voice model, so your voice is sent to OpenAI
              during the call. Your transcript is saved and graded after it.
            </span>
          </p>
        </div>

        <figure className="setup__photo">
          {/* eslint-disable-next-line @next/next/no-img-element -- remote photo, as in the prototype */}
          <img
            src="https://images.unsplash.com/photo-1497366811353-6870744d04b2?auto=format&fit=crop&q=80&w=1000"
            alt="An empty meeting room with a long table"
          />
          <figcaption>
            <ol className="setup__how">
              <li>
                <b>A live conversation.</b> The interviewer asks, listens and follows up. Talk any time
                to interrupt.
              </li>
              <li>
                <b>Jump around freely.</b> Pick any question from the list to go back.
              </li>
              <li>
                <b>Feedback at the end.</b> Scores, a summary and model answers.
              </li>
            </ol>
          </figcaption>
        </figure>
      </div>

      <RecentInterviews sessions={history} />
    </div>
  );
}
