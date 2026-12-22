import { vi } from "vitest";

import type { BankTrack } from "@/lib/bank";
import type {
  Feedback,
  InterviewApi,
  InterviewSession,
  SaveOptions,
  TurnIn,
  VoiceAgentSetup,
} from "@/lib/interview/api";
import type { Speaker } from "@/lib/interview/speaker";

import { INTERVIEW, question } from "./fake-bank";

export function track(slug: string, name: string, count: number, position = 0): BankTrack {
  return { id: `track-${slug}`, slug, name, kind: "topic", description: null, position, question_count: count };
}

export const TRACKS: BankTrack[] = [
  track("mixed", "Mixed", 40, 0),
  track("behavioral", "Behavioural", 12, 1),
  track("quant", "Quant", 9, 5),
  track("brainteasers", "Brain teasers", 2, 7),
];

/** Three questions: a behavioural one, then two quant ones. */
export const CALL_QUESTIONS = [
  INTERVIEW[0],
  INTERVIEW[1],
  question({ id: "q5", topic: "quant", prompt: "What is $E[X]$ for a fair die?" }),
];

export function session(overrides: Partial<InterviewSession> = {}): InterviewSession {
  const questions = overrides.questions ?? CALL_QUESTIONS;
  return {
    id: "s1",
    track_id: "track-mixed",
    mode: "voice",
    status: "active",
    started_at: "2026-12-12T10:00:00Z",
    ended_at: null,
    question_ids: questions.map((q) => q.id),
    questions,
    ...overrides,
  };
}

export const FEEDBACK: Feedback = {
  session_id: "s1",
  overall_score: 7.4,
  summary: "Clear and structured, with room to quantify results.",
  question_scores: [
    {
      question_id: "q1",
      topic: "behavioral",
      score: 7,
      strengths: "Clear situation.\nYou said I, not we.",
      improvements: "Give the result a number.",
      scores: { content: 7, structure: 8, delivery: 6.5, concision: 7.5 },
      model_answer: "<p>Lead with the <strong>result</strong>.</p>",
      star: { situation: "Well set.", task: "Clear goal.", action: "Specific steps.", result: "No numbers." },
    },
    {
      question_id: "q2",
      topic: "quant",
      score: 8,
      strengths: "Named Black-Scholes.",
      improvements: "State the assumptions.",
      scores: { content: 8, structure: 7, delivery: 8.5, concision: 8.5 },
      model_answer: null,
      star: null,
    },
  ],
  next_steps: ["Practise quantifying results."],
  model: "test-model",
  created_at: "2026-12-12T10:20:00Z",
};

/** What the backend's `/voice-agent` returns (see backend/app/voice_agent.py). */
export const VOICE_SETUP: VoiceAgentSetup = {
  callUrl: "http://api.test/api/v1/sessions/s1/voice-call?voice=marin",
  token: async () => "jwt-test",
  headers: () => ({ "X-OpenAI-Key": "sk-student" }),
  session: {
    type: "realtime",
    model: "gpt-realtime-2.1",
    instructions: "# Role & Objective\n- You are the interviewer.",
    output_modalities: ["audio"],
    audio: {
      input: {
        transcription: {
          model: "gpt-live-transcribe",
          prompt: "A mock job interview for quantitative finance roles.",
          keywords: ["Black-Scholes"],
          languages: ["en"],
        },
        noise_reduction: { type: "near_field" },
        turn_detection: { type: "semantic_vad", eagerness: "low", create_response: true, interrupt_response: true },
      },
      output: { voice: "marin" },
    },
    reasoning: { effort: "low" },
  },
};

export function fakeInterviewApi(overrides: Partial<InterviewApi> = {}) {
  const turns: TurnIn[] = [];
  const batches = new Set<string>();
  const api = {
    keyStorage: vi.fn<InterviewApi["keyStorage"]>(async () => ({ can_save: false, saved: null })),
    saveKey: vi.fn(async (key: string) => ({
      last_four: key.slice(-4),
      saved_at: "2026-12-22T10:00:00Z",
      usable: true,
    })),
    deleteKey: vi.fn(async () => {}),
    checkKey: vi.fn<InterviewApi["checkKey"]>(async () => "valid"),
    tracks: vi.fn(async () => TRACKS),
    question: vi.fn(async (id: string) => [...INTERVIEW, ...CALL_QUESTIONS].find((q) => q.id === id) ?? null),
    createSession: vi.fn(async () => session({ id: "s-new" })),
    session: vi.fn(async () => session()),
    // Like the backend: a batch already stored (by its id) stores nothing.
    saveTurns: vi.fn(async (_id: string, more: TurnIn[], options?: SaveOptions) => {
      if (options?.batchId) {
        if (batches.has(options.batchId)) return;
        batches.add(options.batchId);
      }
      turns.push(...more);
    }),
    turns: vi.fn(async () => turns),
    speech: vi.fn(async () => new Blob(["mp3"], { type: "audio/mpeg" })),
    hint: vi.fn(async (_session: string, question: string) => `Hint for ${question}: start with $n = 1$.`),
    voiceAgent: vi.fn(async () => VOICE_SETUP),
    complete: vi.fn(async () => FEEDBACK),
    feedback: vi.fn(async () => FEEDBACK),
    ...overrides,
  } satisfies InterviewApi;
  return api;
}

export function fakeSpeaker() {
  return {
    play: vi.fn<Speaker["play"]>(async () => {}),
    say: vi.fn<Speaker["say"]>(async () => {}),
    stop: vi.fn(),
  } satisfies Speaker;
}
