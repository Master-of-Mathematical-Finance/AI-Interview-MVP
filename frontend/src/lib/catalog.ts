import type { ApiFetchOptions } from "@/lib/api";
import { TOPIC_ORDER } from "@/lib/topics";

/** Shapes returned by the backend catalog API (`/api/v1/tracks`, `/api/v1/questions`). */
export interface Track {
  id: string;
  slug: string;
  name: string;
  kind: "role" | "firm";
  description: string | null;
}

export interface Question {
  id: string;
  topic: string;
  difficulty: number;
  prompt: string;
}

export interface QuestionFilters {
  /** Topic slug, or "" for every topic. */
  topic: string;
  /** Difficulty 1–5, or 0 for every level. */
  difficulty: number;
}

export const NO_FILTERS: QuestionFilters = { topic: "", difficulty: 0 };

export const DIFFICULTY_LEVELS = [1, 2, 3, 4, 5] as const;

/** Questions matching both filters, easiest first, then by topic order. */
export function filterQuestions(questions: Question[], filters: QuestionFilters): Question[] {
  return questions
    .filter((q) => !filters.topic || q.topic === filters.topic)
    .filter((q) => !filters.difficulty || q.difficulty === filters.difficulty)
    .toSorted((a, b) => a.difficulty - b.difficulty || topicRank(a.topic) - topicRank(b.topic));
}

/** The distinct topics in a question list, in the fixed topic order (unknown topics last). */
export function topicsIn(questions: Question[]): string[] {
  return [...new Set(questions.map((q) => q.topic))].toSorted(
    (a, b) => topicRank(a) - topicRank(b) || a.localeCompare(b),
  );
}

function topicRank(topic: string): number {
  const index = TOPIC_ORDER.indexOf(topic);
  return index === -1 ? TOPIC_ORDER.length : index;
}

/** Calls the backend as the signed-in user (injectable for tests). */
export type ApiCall = <T>(path: string, init?: Omit<ApiFetchOptions, "accessToken">) => Promise<T>;

export function fetchTracks(api: ApiCall): Promise<Track[]> {
  return api<Track[]>("/api/v1/tracks");
}

export function fetchTrackQuestions(api: ApiCall, trackSlug: string): Promise<Question[]> {
  return api<Question[]>(`/api/v1/questions?track=${encodeURIComponent(trackSlug)}`);
}
