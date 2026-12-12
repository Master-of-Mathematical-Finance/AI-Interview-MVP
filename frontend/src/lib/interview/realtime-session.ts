/**
 * The OpenAI Agents SDK voice agent behind a small interface, so the call screen
 * can be tested with a fake. In the browser `RealtimeSession` connects over
 * WebRTC, which captures the microphone and plays the interviewer's audio.
 */

import { RealtimeAgent, RealtimeSession, tool, type RealtimeItem } from "@openai/agents/realtime";
import { z } from "zod";

import type { VoiceAgentGrant } from "./api";
import {
  END_INTERVIEW_TOOL,
  NEXT_QUESTION_TOOL,
  sessionConfig,
  type HistoryItem,
  type MoveReason,
} from "./voice-agent";

/** What the agent's tools do; the call screen supplies them. */
export interface VoiceHandlers {
  nextQuestion(reason: MoveReason): Promise<string>;
  endInterview(): Promise<string>;
}

export interface VoiceEvents {
  /** The conversation so far (user and assistant messages, tool calls). */
  history(items: HistoryItem[]): void;
  agentSpeaking(speaking: boolean): void;
  candidateSpeaking(speaking: boolean): void;
  /** The candidate's words as they are transcribed, before the line completes. */
  candidateDraft(text: string): void;
  disconnected(): void;
  error(message: string): void;
}

export interface VoiceSession {
  /** Opens the call (asks for the microphone). Rejects if it can't. */
  connect(): Promise<void>;
  /** Tells the agent something as the app (a system message) and lets it respond. */
  say(appMessage: string): void;
  /** The candidate's typed answer, as their own turn. */
  sendText(text: string): void;
  /** Stops the interviewer mid-sentence. */
  interrupt(): void;
  mute(muted: boolean): void;
  close(): void;
}

export type VoiceSessionFactory = (
  grant: VoiceAgentGrant,
  handlers: VoiceHandlers,
  events: Partial<VoiceEvents>,
) => VoiceSession;

/** Whether this browser can run the live voice call at all. */
export function voiceCallSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.RTCPeerConnection === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

function message(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "error" in error) return message((error as { error: unknown }).error);
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

/** The real voice session: the Agents SDK's `RealtimeAgent` in a `RealtimeSession`. */
export const realtimeVoiceSession: VoiceSessionFactory = (grant, handlers, events) => {
  const config = sessionConfig(grant.session);
  const agent = new RealtimeAgent({
    name: "Interviewer",
    instructions: grant.session.instructions,
    voice: grant.session.audio?.output?.voice,
    tools: [
      tool({
        ...NEXT_QUESTION_TOOL,
        parameters: z.object({ reason: z.enum(["answered", "skipped"]) }),
        execute: async ({ reason }) => handlers.nextQuestion(reason),
      }),
      tool({
        ...END_INTERVIEW_TOOL,
        parameters: z.object({}),
        execute: async () => handlers.endInterview(),
      }),
    ],
  });
  const session = new RealtimeSession(agent, {
    model: grant.session.model,
    config,
    // Interview transcripts stay out of OpenAI's tracing dashboard.
    tracingDisabled: true,
  });

  const drafts = new Map<string, string>();
  session.on("history_updated", (history: RealtimeItem[]) => {
    for (const item of history) {
      const done =
        item.type === "message" &&
        item.role === "user" &&
        item.content.some((c) => c.type === "input_audio" && typeof c.transcript === "string");
      if (done) drafts.delete(item.itemId);
    }
    events.candidateDraft?.([...drafts.values()].join(" "));
    events.history?.(history as HistoryItem[]);
  });
  session.on("audio_start", () => events.agentSpeaking?.(true));
  session.on("audio_stopped", () => events.agentSpeaking?.(false));
  session.on("audio_interrupted", () => events.agentSpeaking?.(false));
  session.on("error", (e) => events.error?.(message(e)));
  session.on("transport_event", (event) => {
    if (event.type === "input_audio_buffer.speech_started") events.candidateSpeaking?.(true);
    else if (event.type === "input_audio_buffer.speech_stopped") events.candidateSpeaking?.(false);
    else if (event.type === "conversation.item.input_audio_transcription.delta") {
      const { item_id: id, delta } = event as { item_id?: string; delta?: string };
      if (id && delta) {
        drafts.set(id, `${drafts.get(id) ?? ""}${delta}`);
        events.candidateDraft?.([...drafts.values()].join(" "));
      }
    }
  });

  let closed = false;
  return {
    async connect() {
      await session.connect({ apiKey: grant.client_secret });
      session.transport.on("connection_change", (status) => {
        if (status === "disconnected" && !closed) events.disconnected?.();
      });
    },
    say(appMessage) {
      session.transport.sendEvent({
        type: "conversation.item.create",
        item: { type: "message", role: "system", content: [{ type: "input_text", text: appMessage }] },
      });
      if (session.transport.requestResponse) session.transport.requestResponse();
      else session.transport.sendEvent({ type: "response.create" });
    },
    sendText(text) {
      session.sendMessage(text);
    },
    interrupt() {
      session.interrupt();
    },
    mute(muted) {
      session.mute(muted);
    },
    close() {
      closed = true;
      session.close();
    },
  };
};
