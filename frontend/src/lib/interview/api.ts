import { ApiError, apiFetch, apiUrl } from "@/lib/api";
import type { BankQuestion, BankTrack } from "@/lib/bank";
import {
  keepOpenAIKeyFor,
  openAIKeyHeader,
  readSignIn,
  signInOf,
  type KeyStorage,
  type SavedKey,
} from "@/lib/openai-key";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";
import type { Interviewer } from "@/lib/interview/interviewers";
import type { Voice } from "@/lib/interview/voices";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export * from "@/lib/interview/voices";

/** Shapes from the mock interview API (`/api/v1/sessions`, `/api/v1/me/progress`). */

/**
 * What the live voice interviewer needs. The browser never calls OpenAI: its
 * WebRTC offer goes to `callUrl` on our API with the student's OpenAI key, and
 * our API opens the call with that and this same `session` config (OpenAI's
 * snake_case shape).
 */
export interface VoiceAgentSetup {
  session: RealtimeSessionPayload;
  /** Where the browser's WebRTC offer goes (`POST /sessions/{id}/voice-call`). */
  callUrl: string;
  /** The bearer for that request: the student's own sign-in token. */
  token: () => Promise<string>;
  /** Sent with that request too: the student's OpenAI key. */
  headers: () => Record<string, string>;
}

export interface RealtimeSessionPayload {
  type: "realtime";
  model: string;
  instructions: string;
  output_modalities?: ("audio" | "text")[];
  audio?: {
    input?: {
      transcription?: {
        model?: string;
        prompt?: string;
        language?: string;
        languages?: string[];
        keywords?: string[];
      } | null;
      noise_reduction?: { type: string } | null;
      turn_detection?: {
        type?: string;
        eagerness?: "auto" | "low" | "medium" | "high";
        create_response?: boolean;
        interrupt_response?: boolean;
        silence_duration_ms?: number;
        prefix_padding_ms?: number;
        threshold?: number;
        idle_timeout_ms?: number;
      } | null;
    };
    output?: { voice?: string; speed?: number };
  };
  reasoning?: { effort?: "minimal" | "low" | "medium" | "high" | "xhigh" };
}

/** What the interviewer says before reading a question. */
export type SpeechIntro = "none" | "first" | "next" | "last";

export interface InterviewSession {
  id: string;
  track_id: string;
  mode: "voice" | "text";
  status: "active" | "completed" | "scored" | "failed";
  started_at: string;
  ended_at: string | null;
  question_ids: string[];
  questions: BankQuestion[];
}

export interface SubScores {
  content: number;
  structure: number;
  delivery: number;
  concision: number;
}

export interface StarNotes {
  situation: string;
  task: string;
  action: string;
  result: string;
}

export interface QuestionScore {
  question_id: string | null;
  topic: string;
  score: number;
  strengths: string;
  improvements: string;
  scores?: SubScores | null;
  model_answer?: string | null;
  star?: StarNotes | null;
  /** `false`: nothing was answered, and the score of 0 is no score. Absent on older reports. */
  answered?: boolean;
  /** The interviewer explained the answer. */
  help_given?: boolean;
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

/** What the interviewer puts on the board beside a question: a hint, or a key point of the answer. */
export type BoardKind = "hint" | "point";

export interface TurnIn {
  speaker: "interviewer" | "candidate";
  content: string;
  question_id: string | null;
  /** The attempt (one visit to the question) the turn belongs to; absent in older ones. */
  attempt_id?: string | null;
  /**
   * `marker`: the app's record that the question was put; `line`: anything said;
   * `explained`: the app's record that the interviewer started explaining the answer.
   * Absent on turns saved before turns had a kind.
   */
  kind?: "marker" | "line" | "explained" | BoardKind | null;
  /** When the turn began (ms since the epoch): an attempt's turns read back in this order. */
  began_at?: number | null;
}

export interface SaveOptions {
  /** Aborts the request. */
  signal?: AbortSignal;
  /** Names the batch: resent after a timeout, it is stored once. */
  batchId?: string;
}

export interface ProgressPoint {
  session_id: string;
  track_name: string;
  started_at: string;
  overall_score: number;
  topic_scores: Record<string, number>;
  question_count: number;
  answered_count: number;
}

export interface Progress {
  sessions: ProgressPoint[];
  topics: { topic: string; average_score: number; attempts: number }[];
}

export interface NewSession {
  trackId: string;
  /** A fresh random set of this many questions from the track... */
  questionCount?: number;
  /** ...or exactly these questions, in this order. */
  questionIds?: string[];
}

/** Whether OpenAI accepts a key; `unknown` when it couldn't say. */
export type KeyStatus = "valid" | "rejected" | "unknown";

export interface InterviewApi {
  // These four reject if the student's sign-in ends or changes meanwhile.
  /** Whether the server keeps a key for the student, and could. */
  keyStorage(): Promise<KeyStorage>;
  /** Asks OpenAI about this key, or without one about the key the server keeps. */
  checkKey(key?: string): Promise<KeyStatus>;
  /** Has the server keep this key in place of any earlier one; 424 if OpenAI rejects it. */
  saveKey(key: string): Promise<SavedKey>;
  deleteKey(): Promise<void>;
  tracks(): Promise<BankTrack[]>;
  question(id: string): Promise<BankQuestion | null>;
  createSession(input: NewSession): Promise<InterviewSession>;
  session(id: string): Promise<InterviewSession>;
  /** Saves turns; with `batchId`, a batch the session already stored is stored again as nothing. */
  saveTurns(sessionId: string, turns: TurnIn[], options?: SaveOptions): Promise<void>;
  turns(sessionId: string, signal?: AbortSignal): Promise<TurnIn[]>;
  speech(sessionId: string, questionId: string, voice: Voice, intro: SpeechIntro): Promise<Blob>;
  voiceAgent(sessionId: string, voice: Voice, interviewer: Interviewer): Promise<VoiceAgentSetup>;
  /** A hint for one of the session's questions: the same one each time. */
  hint(sessionId: string, questionId: string): Promise<string>;
  complete(sessionId: string): Promise<Feedback>;
  feedback(sessionId: string): Promise<Feedback>;
}

/**
 * The signed-in student's access token for our API. A key kept during another
 * sign-in goes first: this tab may have missed the sign-out.
 */
async function accessToken(): Promise<string> {
  const { data } = await getSupabaseBrowserClient().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError(401, "You are signed out. Sign in again to continue.");
  keepOpenAIKeyFor(signInOf(token));
  return token;
}

/** As the signed-in user, with the OpenAI key kept for them. */
async function keyedApiFetch<T>(path: string, init: RequestInit): Promise<T> {
  const token = await accessToken();
  return apiFetch<T>(path, { ...init, accessToken: token, headers: openAIKeyHeader() });
}

/** POSTs as the signed-in user and returns the response body as a blob (audio). */
async function authedBlob(path: string, body: unknown): Promise<Blob> {
  const token = await accessToken();
  const response = await fetch(apiUrl(path), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...openAIKeyHeader() },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new ApiError(response.status, `Request failed with status ${response.status}`);
  return response.blob();
}

/**
 * A request about the student's key. It belongs to the sign-in it was typed or kept
 * in: if that has ended, even in another tab or while our API answers, neither the
 * key nor the answer is the present student's.
 */
async function keyFetch<T>(path: string, init: RequestInit, key?: string): Promise<T> {
  const signIn = readSignIn();
  const sameSignIn = async () => {
    const token = await accessToken();
    if (readSignIn() !== signIn) throw new ApiError(401, "Your sign-in changed. Enter your key again.");
    return token;
  };
  const token = await sameSignIn();
  const answer = await apiFetch<T>(`/api/v1/openai-key${path}`, {
    ...init,
    accessToken: token,
    headers: openAIKeyHeader(key ?? null),
  });
  await sameSignIn();
  return answer;
}

const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

export const interviewApi: InterviewApi = {
  async keyStorage() {
    await accessToken(); // in a new tab, this is what says which sign-in it is
    return keyFetch<KeyStorage>("", { method: "GET" });
  },
  checkKey: async (key) => (await keyFetch<{ status: KeyStatus }>("/check", { method: "POST" }, key)).status,
  saveKey: (key) => keyFetch<SavedKey>("", { method: "PUT" }, key),
  deleteKey: () => keyFetch<void>("", { method: "DELETE" }),
  tracks: () => authedApiFetch<BankTrack[]>("/api/v1/tracks"),
  async question(id) {
    const all = await authedApiFetch<BankQuestion[]>("/api/v1/questions");
    return all.find((q) => q.id === id) ?? null;
  },
  createSession: ({ trackId, questionCount, questionIds }) =>
    authedApiFetch<InterviewSession>(
      "/api/v1/sessions",
      post({
        track_id: trackId,
        mode: "voice",
        ...(questionIds ? { question_ids: questionIds } : { question_count: questionCount }),
      }),
    ),
  session: (id) => authedApiFetch<InterviewSession>(`/api/v1/sessions/${encodeURIComponent(id)}`),
  async saveTurns(sessionId, turns, { signal, batchId } = {}) {
    await authedApiFetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}/turns`, {
      ...post(batchId ? { turns, batch_id: batchId } : { turns }),
      signal,
    });
  },
  turns: (sessionId, signal) =>
    authedApiFetch<TurnIn[]>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/turns`, { signal }),
  speech: (sessionId, questionId, voice, intro) =>
    authedBlob(`/api/v1/sessions/${encodeURIComponent(sessionId)}/speech`, {
      question_id: questionId,
      voice,
      intro,
    }),
  async voiceAgent(sessionId, voice, interviewer) {
    const path = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
    const { session } = await keyedApiFetch<{ session: RealtimeSessionPayload }>(
      `${path}/voice-agent`,
      post({ voice, interviewer }),
    );
    return {
      session,
      callUrl: apiUrl(`${path}/voice-call?${new URLSearchParams({ voice, interviewer })}`),
      token: accessToken,
      headers: () => openAIKeyHeader(),
    };
  },
  async hint(sessionId, questionId) {
    const path = `/api/v1/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(questionId)}/hint`;
    // Our server gives OpenAI a minute: past that, the connection has stalled.
    const signal = AbortSignal.timeout(65_000);
    return (await keyedApiFetch<{ hint: string }>(path, { ...post({}), signal })).hint;
  },
  complete: (sessionId) =>
    keyedApiFetch<Feedback>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/complete`, post({})),
  feedback: (sessionId) => authedApiFetch<Feedback>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/feedback`),
};
