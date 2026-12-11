/** Feedback and progress shapes from the backend, and helpers to present them. */
import { TOPIC_ORDER } from "@/lib/topics";

export interface QuestionScore {
  question_id: string | null;
  topic: string;
  score: number;
  strengths: string;
  improvements: string;
}

export interface Feedback {
  session_id: string;
  overall_score: number;
  summary: string;
  question_scores: QuestionScore[];
  next_steps: string[];
  model: string;
  created_at: string;
}

export interface TranscriptTurn {
  speaker: "interviewer" | "candidate";
  content: string;
  question_id: string | null;
}

export interface InterviewSession {
  id: string;
  track_id: string;
  mode: "voice" | "text";
  status: "active" | "completed" | "scored" | "failed";
  started_at: string;
  ended_at: string | null;
}

export interface ProgressPoint {
  session_id: string;
  track_name: string;
  started_at: string;
  overall_score: number;
  topic_scores: Record<string, number>;
}

export interface Progress {
  sessions: ProgressPoint[];
  topics: { topic: string; average_score: number; attempts: number }[];
}

/** Scores are out of 10, shown to one decimal. */
export function formatScore(score: number): string {
  return (Math.round(score * 10) / 10).toFixed(1);
}

const dateFormat = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", year: "numeric" });

export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}

export interface TrendPoint {
  sessionId: string;
  date: string;
  score: number;
}

export interface TopicTrend {
  topic: string;
  points: TrendPoint[];
}

/** One trend per topic (fixed topic order, unknown topics last), oldest session first. */
export function topicTrends(sessions: ProgressPoint[]): TopicTrend[] {
  const byTopic = new Map<string, TrendPoint[]>();
  const ordered = sessions.toSorted((a, b) => a.started_at.localeCompare(b.started_at));
  for (const session of ordered) {
    for (const [topic, score] of Object.entries(session.topic_scores)) {
      const points = byTopic.get(topic) ?? [];
      points.push({ sessionId: session.session_id, date: session.started_at, score });
      byTopic.set(topic, points);
    }
  }
  const rank = (t: string) => (TOPIC_ORDER.includes(t) ? TOPIC_ORDER.indexOf(t) : TOPIC_ORDER.length);
  return [...byTopic.entries()]
    .toSorted(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([topic, points]) => ({ topic, points }));
}
