"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useState } from "react";

import { MathText } from "@/components/math-text";
import { ApiError } from "@/lib/api";
import {
  type ApiCall,
  DIFFICULTY_LEVELS,
  NO_FILTERS,
  type Question,
  type QuestionFilters,
  type Track,
  fetchTrackQuestions,
  fetchTracks,
  filterQuestions,
  topicsIn,
} from "@/lib/catalog";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";
import { topicStyle } from "@/lib/topics";

type Load<T> =
  | { state: "loading" }
  | { state: "error"; error: unknown }
  | { state: "ready"; data: T };

const defaultApi: ApiCall = (path, init) => authedApiFetch(path, init);

function errorMessage(error: unknown, what: string): string {
  if (error instanceof ApiError && error.status === 401) return error.message;
  return `We couldn't load ${what}. Check your connection and try again.`;
}

/**
 * Loads `load()` on mount and whenever `key` changes; `retry` reloads. A result
 * is shown only for the request that produced it, so a new request reads as
 * loading without resetting state inside the effect.
 */
function useLoad<T>(load: () => Promise<T>, key: string) {
  const [attempt, setAttempt] = useState(0);
  const request = `${key}#${attempt}`;
  const [settled, setSettled] = useState<{ request: string; result: Load<T> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => !cancelled && setSettled({ request, result: { state: "ready", data } }),
      (error: unknown) => !cancelled && setSettled({ request, result: { state: "error", error } }),
    );
    return () => {
      cancelled = true;
    };
    // `load` is rebuilt each render; `request` is what should re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const result: Load<T> = settled?.request === request ? settled.result : { state: "loading" };
  return { result, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

export function PracticeBoard({ api = defaultApi }: { api?: ApiCall }) {
  const tracks = useLoad(() => fetchTracks(api), "tracks");
  const [selected, setSelected] = useState<string | null>(null);

  if (tracks.result.state === "loading") {
    return (
      <p className="status" role="status">
        Loading tracks…
      </p>
    );
  }
  if (tracks.result.state === "error") {
    return <LoadError message={errorMessage(tracks.result.error, "tracks")} onRetry={tracks.retry} />;
  }

  const list = tracks.result.data;
  if (list.length === 0) {
    return (
      <div className="empty">
        <h2>No tracks yet</h2>
        <p>Tracks appear here once they are added. Check back soon.</p>
      </div>
    );
  }

  const track = list.find((t) => t.slug === selected) ?? list[0];

  return (
    <div className="practice">
      <div className="practice__side">
        <TrackPicker tracks={list} selected={track.slug} onSelect={setSelected} />
        <StartInterview track={track} api={api} />
      </div>
      <QuestionBank key={track.slug} track={track} api={api} />
    </div>
  );
}

function TrackPicker({
  tracks,
  selected,
  onSelect,
}: {
  tracks: Track[];
  selected: string;
  onSelect: (slug: string) => void;
}) {
  return (
    <fieldset className="track-picker">
      <legend>Track</legend>
      {tracks.map((track) => (
        <label key={track.slug} className="track-option">
          <input
            type="radio"
            name="track"
            value={track.slug}
            checked={track.slug === selected}
            onChange={() => onSelect(track.slug)}
          />
          <span className="track-option__body">
            <span className="track-option__name">{track.name}</span>
            {track.description && (
              <span className="track-option__description">{track.description}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function StartInterview({ track, api }: { track: Track; api: ApiCall }) {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const session = await api<{ id: string }>("/api/v1/sessions", {
        method: "POST",
        body: JSON.stringify({ track_id: track.id, mode: "voice" }),
      });
      router.push(`/interview/${encodeURIComponent(session.id)}`);
    } catch (error) {
      setError(
        error instanceof ApiError && error.status === 401
          ? error.message
          : "We couldn't start the interview. Check your connection and try again.",
      );
      setStarting(false);
    }
  }

  return (
    <div className="start-interview">
      <button type="button" className="button button--primary" onClick={start} disabled={starting}>
        {starting ? "Starting…" : `Start ${track.name} interview`}
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function QuestionBank({ track, api }: { track: Track; api: ApiCall }) {
  const questions = useLoad(() => fetchTrackQuestions(api, track.slug), track.slug);
  const [filters, setFilters] = useState<QuestionFilters>(NO_FILTERS);
  const headingId = useId();

  return (
    <section className="question-bank" aria-labelledby={headingId}>
      <h2 id={headingId}>{track.name} questions</h2>
      {questions.result.state === "loading" && (
        <p className="status" role="status">
          Loading questions…
        </p>
      )}
      {questions.result.state === "error" && (
        <LoadError message={errorMessage(questions.result.error, "questions")} onRetry={questions.retry} />
      )}
      {questions.result.state === "ready" && (
        <QuestionList questions={questions.result.data} filters={filters} onFilter={setFilters} />
      )}
    </section>
  );
}

function QuestionList({
  questions,
  filters,
  onFilter,
}: {
  questions: Question[];
  filters: QuestionFilters;
  onFilter: (filters: QuestionFilters) => void;
}) {
  const topicId = useId();
  const difficultyId = useId();

  if (questions.length === 0) {
    return (
      <div className="empty">
        <p>This track has no questions yet.</p>
      </div>
    );
  }

  const shown = filterQuestions(questions, filters);
  const filtered = filters.topic !== "" || filters.difficulty !== 0;

  return (
    <>
      <div className="filters">
        <div className="field">
          <label className="field__label" htmlFor={topicId}>
            Topic
          </label>
          <select
            id={topicId}
            className="input"
            value={filters.topic}
            onChange={(e) => onFilter({ ...filters, topic: e.target.value })}
          >
            <option value="">All topics</option>
            {topicsIn(questions).map((topic) => (
              <option key={topic} value={topic}>
                {topicStyle(topic).label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor={difficultyId}>
            Difficulty
          </label>
          <select
            id={difficultyId}
            className="input"
            value={filters.difficulty}
            onChange={(e) => onFilter({ ...filters, difficulty: Number(e.target.value) })}
          >
            <option value={0}>All levels</option>
            {DIFFICULTY_LEVELS.map((level) => (
              <option key={level} value={level}>
                Level {level}
              </option>
            ))}
          </select>
        </div>
      </div>

      <p className="question-count" role="status">
        {shown.length === questions.length
          ? `${questions.length} ${questions.length === 1 ? "question" : "questions"}`
          : `${shown.length} of ${questions.length} questions`}
      </p>

      {shown.length === 0 ? (
        <div className="empty">
          <p>No questions match these filters.</p>
          <button type="button" className="button button--quiet" onClick={() => onFilter(NO_FILTERS)}>
            Clear filters
          </button>
        </div>
      ) : (
        <ol className="question-list">
          {shown.map((question) => {
            const topic = topicStyle(question.topic);
            return (
              <li key={question.id} className="question">
                <div className="question__meta">
                  <span
                    className="topic-chip"
                    style={{ "--topic": `var(${topic.colorVar})` } as React.CSSProperties}
                  >
                    {topic.label}
                  </span>
                  <span className="difficulty">
                    Level {question.difficulty}
                    <span className="visually-hidden"> of 5</span>
                    <span className="difficulty__pips" aria-hidden="true">
                      {DIFFICULTY_LEVELS.map((level) => (
                        <span key={level} data-on={level <= question.difficulty} />
                      ))}
                    </span>
                  </span>
                </div>
                <p className="question__prompt">
                  <MathText text={question.prompt} />
                </p>
              </li>
            );
          })}
        </ol>
      )}
      {filtered && shown.length > 0 && (
        <button type="button" className="button button--quiet" onClick={() => onFilter(NO_FILTERS)}>
          Clear filters
        </button>
      )}
    </>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="load-error">
      <p className="form-error" role="alert">
        {message}
      </p>
      <button type="button" className="button button--quiet" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
