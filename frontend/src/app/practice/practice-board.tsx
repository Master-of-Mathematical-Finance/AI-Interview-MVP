"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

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
import { useLoad } from "@/lib/use-load";
import { topicStyle } from "@/lib/topics";

const defaultApi: ApiCall = (path, init) => authedApiFetch(path, init);

function errorMessage(error: unknown, what: string): string {
  if (error instanceof ApiError && error.status === 401) return error.message;
  return `We couldn't load ${what}. Check your connection and try again.`;
}

export function PracticeBoard({ api = defaultApi }: { api?: ApiCall }) {
  const tracks = useLoad(() => fetchTracks(api), "tracks");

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

  return <TrackWorkspace tracks={list} api={api} />;
}

function TrackWorkspace({ tracks, api }: { tracks: Track[]; api: ApiCall }) {
  const [selected, setSelected] = useState<string | null>(null);
  const track = tracks.find((t) => t.slug === selected) ?? tracks[0];
  const starter = useStartInterview(api, track);

  return (
    <div className="practice">
      <div className="practice__side">
        <TrackPicker tracks={tracks} selected={track.slug} onSelect={setSelected} />
        <StartInterview track={track} starter={starter} />
      </div>
      <QuestionBank key={track.slug} track={track} api={api} starter={starter} />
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

/** Which button started the request, so its own error shows next to it. */
type StartKey = "track" | "drill" | `question:${string}`;

interface Starter {
  start(key: StartKey, questionIds?: string[]): void;
  pending: StartKey | null;
  error: { key: StartKey; message: string } | null;
}

/** Creates a voice session (a full interview, or a drill on chosen questions) and opens it. */
function useStartInterview(api: ApiCall, track: Track): Starter {
  const router = useRouter();
  const [pending, setPending] = useState<StartKey | null>(null);
  const [error, setError] = useState<Starter["error"]>(null);

  // Buttons stay disabled while the new interview opens. Next keeps this
  // page's state when it navigates away, so re-enable them when the page is
  // hidden; otherwise they are still disabled when the student comes back.
  useEffect(() => () => setPending(null), []);

  async function start(key: StartKey, questionIds: string[] = []) {
    setPending(key);
    setError(null);
    try {
      const session = await api<{ id: string }>("/api/v1/sessions", {
        method: "POST",
        body: JSON.stringify({
          track_id: track.id,
          mode: "voice",
          ...(questionIds.length > 0 && { question_ids: questionIds }),
        }),
      });
      router.push(`/interview/${encodeURIComponent(session.id)}`);
    } catch (error) {
      setError({
        key,
        message:
          error instanceof ApiError && error.status === 401
            ? error.message
            : "We couldn't start the interview. Check your connection and try again.",
      });
      setPending(null);
    }
  }

  return { start: (key, ids) => void start(key, ids), pending, error };
}

function StartError({ starter, at }: { starter: Starter; at: StartKey }) {
  if (starter.error?.key !== at) return null;
  return (
    <p className="form-error" role="alert">
      {starter.error.message}
    </p>
  );
}

function StartInterview({ track, starter }: { track: Track; starter: Starter }) {
  return (
    <div className="start-interview">
      <button
        type="button"
        className="button button--primary"
        onClick={() => starter.start("track")}
        disabled={starter.pending !== null}
      >
        {starter.pending === "track" ? "Starting…" : `Start ${track.name} interview`}
      </button>
      <StartError starter={starter} at="track" />
    </div>
  );
}

function QuestionBank({ track, api, starter }: { track: Track; api: ApiCall; starter: Starter }) {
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
        <QuestionList
          questions={questions.result.data}
          filters={filters}
          onFilter={setFilters}
          starter={starter}
        />
      )}
    </section>
  );
}

function QuestionList({
  questions,
  filters,
  onFilter,
  starter,
}: {
  questions: Question[];
  filters: QuestionFilters;
  onFilter: (filters: QuestionFilters) => void;
  starter: Starter;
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

      {filtered && shown.length > 0 && (
        <div className="drill">
          <button
            type="button"
            className="button button--primary"
            disabled={starter.pending !== null}
            onClick={() =>
              starter.start(
                "drill",
                shown.slice(0, MAX_DRILL_QUESTIONS).map((q) => q.id),
              )
            }
          >
            {starter.pending === "drill" ? "Starting…" : drillLabel(shown.length)}
          </button>
          <StartError starter={starter} at="drill" />
        </div>
      )}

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
                <div className="question__actions">
                  <button
                    type="button"
                    className="button button--quiet button--small"
                    disabled={starter.pending !== null}
                    onClick={() => starter.start(`question:${question.id}`, [question.id])}
                  >
                    {starter.pending === `question:${question.id}` ? "Starting…" : "Practise this question"}
                  </button>
                  <StartError starter={starter} at={`question:${question.id}`} />
                </div>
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

/** The backend accepts at most this many questions per drill. */
export const MAX_DRILL_QUESTIONS = 5;

function drillLabel(count: number): string {
  if (count > MAX_DRILL_QUESTIONS) return `Drill the first ${MAX_DRILL_QUESTIONS} of these ${count} questions`;
  return count === 1 ? "Drill this question" : `Drill these ${count} questions`;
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
