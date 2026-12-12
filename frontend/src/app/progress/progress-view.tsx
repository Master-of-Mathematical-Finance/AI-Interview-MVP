"use client";

import Link from "next/link";

import { TopicTrendChart } from "@/components/topic-trend";
import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import { type Progress, formatDate, formatScore, topicTrends } from "@/lib/results";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";
import { topicStyle } from "@/lib/topics";
import { useLoad } from "@/lib/use-load";

const defaultApi: ApiCall = (path, init) => authedApiFetch(path, init);

export function ProgressView({ api = defaultApi }: { api?: ApiCall }) {
  const { result, retry } = useLoad(() => api<Progress>("/api/v1/me/progress"), "progress");

  if (result.state === "loading") {
    return (
      <p className="status" role="status">
        Loading your progress…
      </p>
    );
  }
  if (result.state === "error") {
    const message =
      result.error instanceof ApiError && result.error.status === 401
        ? result.error.message
        : "We couldn't load your progress. Check your connection and try again.";
    return (
      <div className="load-error">
        <p className="form-error" role="alert">
          {message}
        </p>
        <button type="button" className="button button--quiet" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }

  const { sessions } = result.data;
  if (sessions.length === 0) {
    return (
      <div className="empty">
        <h2>No scored interviews yet</h2>
        <p>Finish an interview and its scores show up here, by topic, over time.</p>
        <Link className="button button--primary" href="/interview">
          Start practising
        </Link>
      </div>
    );
  }

  const trends = topicTrends(sessions);
  const newestFirst = sessions.toSorted((a, b) => b.started_at.localeCompare(a.started_at));
  const topics = trends.map((t) => t.topic);

  return (
    <div className="progress">
      {trends.length > 0 && (
        <section aria-labelledby="trends-heading" className="report__section">
          <h2 id="trends-heading">Scores by topic</h2>
          <p className="report__meta">Each panel shows one topic&apos;s score (out of 10) in every interview that covered it.</p>
          <div className="trend-grid">
            {trends.map((trend) => (
              <TopicTrendChart key={trend.topic} trend={trend} />
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="history-heading" className="report__section">
        <h2 id="history-heading">Interview history</h2>
        <div className="table-scroll">
          <table className="data-table">
            <caption className="visually-hidden">Scores out of 10 for each interview, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Track</th>
                <th scope="col" className="num">
                  Overall
                </th>
                {topics.map((topic) => (
                  <th key={topic} scope="col" className="num">
                    {topicStyle(topic).label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {newestFirst.map((session) => (
                <tr key={session.session_id}>
                  <th scope="row">
                    <Link href={`/interview/${encodeURIComponent(session.session_id)}`}>
                      {formatDate(session.started_at)}
                    </Link>
                  </th>
                  <td>{session.track_name}</td>
                  <td className="num">{formatScore(session.overall_score)}</td>
                  {topics.map((topic) => (
                    <td key={topic} className="num">
                      {topic in session.topic_scores ? (
                        formatScore(session.topic_scores[topic])
                      ) : (
                        <span aria-label="not covered">–</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
