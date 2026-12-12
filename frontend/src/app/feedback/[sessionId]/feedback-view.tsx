"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import {
  type Feedback,
  type InterviewSession,
  type TranscriptTurn,
  formatDate,
  formatScore,
} from "@/lib/results";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";
import { topicStyle } from "@/lib/topics";

type View =
  | { kind: "loading" }
  | { kind: "ready"; feedback: Feedback; transcript: TranscriptTurn[] }
  /** The interview ended and scoring may still be running. */
  | { kind: "pending" }
  | { kind: "scoring" }
  | { kind: "unscored"; message: string }
  | { kind: "active" }
  | { kind: "error"; message: string; retry: boolean };

const defaultApi: ApiCall = (path, init) => authedApiFetch(path, init);

export interface FeedbackViewProps {
  sessionId: string;
  api?: ApiCall;
  /** How often to check again while scoring is pending, and how many times. */
  pollMs?: number;
  maxPolls?: number;
}

export function FeedbackView({ sessionId, api = defaultApi, pollMs = 3000, maxPolls = 10 }: FeedbackViewProps) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const polls = useRef(0);
  const base = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;

  const show = useCallback(
    async (feedback: Feedback) => {
      const transcript = await api<TranscriptTurn[]>(`${base}/turns`).catch(() => []);
      setView({ kind: "ready", feedback, transcript });
    },
    [api, base],
  );

  const load = useCallback(async () => {
    try {
      await show(await api<Feedback>(`${base}/feedback`));
      return;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        setView({ kind: "error", ...loadError(error) });
        return;
      }
    }
    try {
      const session = await api<InterviewSession>(base);
      if (session.status === "active") setView({ kind: "active" });
      else if (session.status === "failed") setView({ kind: "unscored", message: "Scoring didn't finish." });
      else if (polls.current >= maxPolls) {
        setView({ kind: "unscored", message: "Scoring is taking longer than expected." });
      } else setView({ kind: "pending" });
    } catch (error) {
      setView({ kind: "error", ...loadError(error) });
    }
  }, [api, base, maxPolls, show]);

  useEffect(() => {
    // Initial load; state is set only after the request settles.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  useEffect(() => {
    if (view.kind !== "pending") return;
    const timer = setTimeout(() => {
      polls.current += 1;
      void load();
    }, pollMs);
    return () => clearTimeout(timer);
  }, [view, load, pollMs]);

  async function retryScoring() {
    setView({ kind: "scoring" });
    try {
      await show(await api<Feedback>(`${base}/complete`, { method: "POST" }));
    } catch (error) {
      if (error instanceof ApiError && error.status === 503) {
        setView({ kind: "unscored", message: "Scoring isn't switched on for Superday yet. Try again later." });
      } else if (error instanceof ApiError && error.status === 422) {
        setView({ kind: "error", message: "No answer was recorded in this interview, so there is nothing to score.", retry: false });
      } else {
        setView({ kind: "unscored", message: "Scoring failed again." });
      }
    }
  }

  switch (view.kind) {
    case "loading":
      return (
        <p className="status" role="status">
          Loading feedback…
        </p>
      );
    case "pending":
    case "scoring":
      return (
        <div className="panel waiting" role="status">
          <h2>Scoring your interview</h2>
          <p>This usually takes a few seconds. The page updates when it&apos;s ready.</p>
        </div>
      );
    case "unscored":
      return (
        <div className="panel waiting">
          <p className="form-error" role="alert">
            {view.message} Your transcript is saved, so you can score it again.
          </p>
          <div className="actions">
            <button type="button" className="button button--primary" onClick={retryScoring}>
              Retry scoring
            </button>
            <Link className="button button--quiet" href="/interview">
              Back to practice
            </Link>
          </div>
        </div>
      );
    case "active":
      return (
        <div className="panel waiting">
          <h2>This interview hasn&apos;t ended</h2>
          <p>Feedback appears once you end the interview.</p>
          <div className="actions">
            <Link className="button button--primary" href={`/interview/${encodeURIComponent(sessionId)}`}>
              Back to the interview
            </Link>
          </div>
        </div>
      );
    case "error":
      return (
        <div className="load-error">
          <p className="form-error" role="alert">
            {view.message}
          </p>
          <div className="actions">
            {view.retry && (
              <button type="button" className="button button--quiet" onClick={() => void load()}>
                Try again
              </button>
            )}
            <Link className="button button--quiet" href="/interview">
              Back to practice
            </Link>
          </div>
        </div>
      );
    case "ready":
      return <FeedbackReport feedback={view.feedback} transcript={view.transcript} />;
  }
}

function loadError(error: unknown): { message: string; retry: boolean } {
  if (error instanceof ApiError && error.status === 401) return { message: error.message, retry: false };
  if (error instanceof ApiError && error.status === 404) {
    return { message: "This interview doesn't exist, or it belongs to another account.", retry: false };
  }
  return { message: "We couldn't load your feedback. Check your connection and try again.", retry: true };
}

function FeedbackReport({ feedback, transcript }: { feedback: Feedback; transcript: TranscriptTurn[] }) {
  return (
    <div className="report">
      <section className="panel report__overall" aria-labelledby="overall-heading">
        <h2 id="overall-heading" className="report__label">
          Overall score
        </h2>
        <p className="score-hero">
          <span className="score-hero__value">{formatScore(feedback.overall_score)}</span>
          <span className="score-hero__max"> / 10</span>
        </p>
        <p className="report__summary">{feedback.summary}</p>
        <p className="report__meta">Scored {formatDate(feedback.created_at)}</p>
      </section>

      {feedback.question_scores.length > 0 && (
        <section aria-labelledby="questions-heading" className="report__section">
          <h2 id="questions-heading">Question by question</h2>
          <ol className="score-list">
            {feedback.question_scores.map((item, index) => {
              const topic = topicStyle(item.topic);
              return (
                <li key={`${item.question_id ?? "q"}-${index}`} className="score-card">
                  <div className="score-card__head">
                    <span className="topic-chip" style={{ "--topic": `var(${topic.colorVar})` } as React.CSSProperties}>
                      {topic.label}
                    </span>
                    <span className="score-card__score">
                      {formatScore(item.score)}
                      <span className="score-card__max"> / 10</span>
                    </span>
                  </div>
                  <dl className="score-card__notes">
                    <dt>Strengths</dt>
                    <dd>{item.strengths}</dd>
                    <dt>To improve</dt>
                    <dd>{item.improvements}</dd>
                  </dl>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {feedback.next_steps.length > 0 && (
        <section aria-labelledby="next-heading" className="report__section">
          <h2 id="next-heading">Next steps</h2>
          <ol className="next-steps">
            {feedback.next_steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}

      <details className="report__transcript">
        <summary>
          Transcript <span className="report__meta">({transcript.length} turns)</span>
        </summary>
        {transcript.length === 0 ? (
          <p className="status">No transcript was saved for this interview.</p>
        ) : (
          <ol className="transcript__list">
            {transcript.map((turn, index) => (
              <li key={index} className="transcript__turn" data-speaker={turn.speaker}>
                <span className="transcript__speaker">{turn.speaker === "interviewer" ? "Interviewer" : "You"}</span>
                <p>{turn.content}</p>
              </li>
            ))}
          </ol>
        )}
      </details>

      <div className="actions">
        <Link className="button button--primary" href="/interview">
          Practise again
        </Link>
        <Link className="button button--quiet" href="/progress">
          See your progress
        </Link>
      </div>
    </div>
  );
}
