"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import {
  MICROPHONE_MESSAGES,
  MicrophoneError,
  type RequestMicrophone,
  requestMicrophone as defaultRequestMicrophone,
} from "@/lib/interview/microphone";
import { type HistoryItem, transcript, unsavedTurns } from "@/lib/interview/turns";
import { type ConnectVoice, type VoiceSession, createRealtimeVoice } from "@/lib/interview/voice";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";

interface RealtimeSecret {
  client_secret: string;
  expires_at: number;
  model: string;
  instructions: string;
  voice: string;
}

type Phase =
  | { name: "ready" }
  | { name: "connecting" }
  | { name: "live" }
  | { name: "ending" }
  | { name: "failed"; message: string; retry: "start" | "end" | null };

const defaultApi: ApiCall = (path, init) => authedApiFetch(path, init);

function connectMessage(error: unknown): { message: string; retry: "start" | null } {
  if (error instanceof MicrophoneError) {
    return { message: MICROPHONE_MESSAGES[error.problem], retry: "start" };
  }
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
        return { message: error.message, retry: null };
      case 404:
        return { message: "This interview doesn't exist, or it belongs to another account.", retry: null };
      case 409:
        return { message: "This interview has already ended. Start a new one from Practice.", retry: null };
      case 503:
        return {
          message: "Voice interviews aren't switched on for Superday yet. Try again later.",
          retry: null,
        };
    }
  }
  return {
    message: "We couldn't connect to the interviewer. Check your connection and try again.",
    retry: "start",
  };
}

export interface InterviewRoomProps {
  sessionId: string;
  api?: ApiCall;
  connectVoice?: ConnectVoice;
  requestMicrophone?: RequestMicrophone;
}

export function InterviewRoom({
  sessionId,
  api = defaultApi,
  connectVoice = createRealtimeVoice,
  requestMicrophone = defaultRequestMicrophone,
}: InterviewRoomProps) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ name: "ready" });
  const [history, setHistory] = useState<readonly HistoryItem[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const voice = useRef<VoiceSession | null>(null);
  const historyRef = useRef<readonly HistoryItem[]>([]);
  const saved = useRef(new Set<string>());
  const saving = useRef<Promise<void>>(Promise.resolve());
  const base = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;

  /** Saves new turns in order, one request at a time. Rejects if saving fails. */
  const saveTurns = useCallback(
    (includeInProgress = false) => {
      const run = saving.current
        .catch(() => undefined)
        .then(async () => {
          const turns = unsavedTurns(historyRef.current, saved.current, { includeInProgress });
          if (turns.length === 0) return;
          await api(`${base}/turns`, {
            method: "POST",
            body: JSON.stringify({ turns: turns.map(({ speaker, content }) => ({ speaker, content })) }),
          });
          turns.forEach((turn) => saved.current.add(turn.id));
        });
      saving.current = run;
      return run;
    },
    [api, base],
  );

  useEffect(() => () => voice.current?.close(), []);

  async function start() {
    setPhase({ name: "connecting" });
    setNotice(null);
    let microphone: MediaStream | null = null;
    try {
      microphone = await requestMicrophone();
      const secret = await api<RealtimeSecret>(`${base}/realtime-secret`, { method: "POST" });
      voice.current = await connectVoice(
        {
          clientSecret: secret.client_secret,
          model: secret.model,
          instructions: secret.instructions,
          voice: secret.voice,
          microphone,
        },
        {
          onHistory(items) {
            historyRef.current = items;
            setHistory(items);
            saveTurns().then(
              () => setNotice(null),
              () => setNotice("Some of your answers haven't been saved yet. We'll keep trying."),
            );
          },
          onInterviewerSpeaking: setSpeaking,
          onError() {
            setNotice(
              "The connection to the interviewer had a problem. If it stops responding, end the interview: your answers so far are kept.",
            );
          },
        },
      );
      setPhase({ name: "live" });
    } catch (error) {
      microphone?.getTracks().forEach((track) => track.stop());
      setPhase({ name: "failed", ...connectMessage(error) });
    }
  }

  function toggleMute() {
    const next = !muted;
    voice.current?.mute(next);
    setMuted(next);
  }

  async function end() {
    setPhase({ name: "ending" });
    voice.current?.close();
    voice.current = null;
    setSpeaking(false);
    try {
      await saveTurns(true);
    } catch {
      setPhase({
        name: "failed",
        message: "We couldn't save your last answers. Check your connection, then try again.",
        retry: "end",
      });
      return;
    }
    try {
      await api(`${base}/complete`, { method: "POST" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        setPhase({
          name: "failed",
          message: "There's nothing to score yet: no answer was recorded. Start a new interview from Practice.",
          retry: null,
        });
        return;
      }
      // Scoring failed or isn't available: the feedback page explains and offers a retry.
    }
    router.push(`/feedback/${encodeURIComponent(sessionId)}`);
  }

  const lines = transcript(history);
  const live = phase.name === "live";

  return (
    <div className="interview">
      <div className="interview__bar">
        <p className="interview__status" role="status">
          <span className="status-dot" data-state={phase.name} aria-hidden="true" />
          {phase.name === "ready" && "Not connected"}
          {phase.name === "connecting" && "Connecting…"}
          {live && (speaking ? "Interviewer speaking" : muted ? "Connected · you are muted" : "Listening")}
          {phase.name === "ending" && "Saving and scoring…"}
          {phase.name === "failed" && "Not connected"}
        </p>
        {live && (
          <div className="interview__controls">
            <button type="button" className="button button--quiet" aria-pressed={muted} onClick={toggleMute}>
              {muted ? "Unmute" : "Mute"}
            </button>
            <button type="button" className="button button--primary" onClick={end}>
              End interview
            </button>
          </div>
        )}
      </div>

      {phase.name === "ready" && (
        <div className="panel interview__intro">
          <h2>Ready when you are</h2>
          <p>
            The interviewer will ask questions out loud and follow up on your answers. Speak as you would in a
            real interview; you can cut in at any time. Use headphones so it doesn&apos;t hear itself.
          </p>
          <p>Your browser will ask to use your microphone. Only the transcript is kept, not the audio.</p>
          <button type="button" className="button button--primary" onClick={start}>
            Start interview
          </button>
        </div>
      )}

      {phase.name === "failed" && (
        <div className="panel interview__intro">
          <p className="form-error" role="alert">
            {phase.message}
          </p>
          <div className="interview__controls">
            {phase.retry === "start" && (
              <button type="button" className="button button--primary" onClick={start}>
                Try again
              </button>
            )}
            {phase.retry === "end" && (
              <button type="button" className="button button--primary" onClick={end}>
                Try again
              </button>
            )}
            <Link className="button button--quiet" href="/interview">
              Back to practice
            </Link>
          </div>
        </div>
      )}

      {notice && (
        <p className="interview__notice" role="alert">
          {notice}
        </p>
      )}

      {(live || phase.name === "ending" || lines.length > 0) && (
        <section className="transcript" aria-labelledby="transcript-heading">
          <h2 id="transcript-heading" className="transcript__heading">
            Transcript
          </h2>
          {lines.length === 0 ? (
            <p className="status">The interviewer will start in a moment.</p>
          ) : (
            <ol className="transcript__list" aria-live="polite">
              {lines.map((line) => (
                <li key={line.id} className="transcript__turn" data-speaker={line.speaker}>
                  <span className="transcript__speaker">{line.speaker === "interviewer" ? "Interviewer" : "You"}</span>
                  <p>{line.content}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}
