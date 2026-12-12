/**
 * The OpenAI Agents SDK voice agent behind a small interface, so the call screen
 * can be tested with a fake. In the browser `RealtimeSession` connects over
 * WebRTC, which captures the microphone and plays the interviewer's audio.
 */

import {
  OpenAIRealtimeWebRTC,
  RealtimeAgent,
  RealtimeSession,
  tool,
  type RealtimeItem,
  type RealtimeTransportLayer,
} from "@openai/agents/realtime";
import { z } from "zod";

import type { VoiceAgentSetup } from "./api";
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
  /**
   * The candidate began a turn (speech detected). Arrives before the turn's
   * history item and transcript, so the turn can be filed under the question
   * on screen when they started talking.
   */
  candidateTurn(itemId: string): void;
  /** A turn's transcript will never arrive (transcription failed). */
  transcriptFailed(itemId: string): void;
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
  /** If the candidate is mid-sentence, ends their turn now so it gets transcribed. */
  endTurn(): void;
  mute(muted: boolean): void;
  close(): void;
}

export type VoiceSessionFactory = (
  setup: VoiceAgentSetup,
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

/**
 * The SDK's WebRTC transport, pointed at our API instead of OpenAI: the offer
 * goes to `callUrl` with the student's own sign-in token, and our server opens
 * the call. `useInsecureApiKey` only lifts the SDK's check that the bearer is an
 * OpenAI ephemeral key (`ek_…`); no OpenAI key of any kind is in the browser.
 */
function ourServerWebRtc(setup: VoiceAgentSetup): RealtimeTransportLayer {
  return new OpenAIRealtimeWebRTC({ baseUrl: setup.callUrl, useInsecureApiKey: true });
}

/**
 * The real voice session: the Agents SDK's `RealtimeAgent` in a `RealtimeSession`,
 * over WebRTC through our API unless a transport is given (tests use the SDK's
 * WebSocket one).
 */
export function createRealtimeVoiceSession(
  transport: (setup: VoiceAgentSetup) => RealtimeTransportLayer = ourServerWebRtc,
): VoiceSessionFactory {
  return (setup, handlers, events) => openSession(setup, handlers, events, transport(setup));
}

export const realtimeVoiceSession: VoiceSessionFactory = createRealtimeVoiceSession();

function openSession(
  setup: VoiceAgentSetup,
  handlers: VoiceHandlers,
  events: Partial<VoiceEvents>,
  transport: RealtimeTransportLayer,
): VoiceSession {
  const config = sessionConfig(setup.session);
  const agent = new RealtimeAgent({
    name: "Interviewer",
    instructions: setup.session.instructions,
    voice: setup.session.audio?.output?.voice,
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
    model: setup.session.model,
    config,
    transport,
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
  let speaking = false;
  session.on("transport_event", (event) => {
    const id = (event as { item_id?: string }).item_id;
    if (event.type === "input_audio_buffer.speech_started") {
      speaking = true;
      if (id) events.candidateTurn?.(id);
      events.candidateSpeaking?.(true);
    } else if (event.type === "input_audio_buffer.speech_stopped") {
      speaking = false;
      events.candidateSpeaking?.(false);
    } else if (event.type === "conversation.item.input_audio_transcription.failed") {
      if (id) {
        drafts.delete(id);
        events.candidateDraft?.([...drafts.values()].join(" "));
        events.transcriptFailed?.(id);
      }
    } else if (event.type === "conversation.item.input_audio_transcription.delta") {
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
      await session.connect({ apiKey: setup.token });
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
    endTurn() {
      if (!speaking) return;
      speaking = false;
      session.transport.sendEvent({ type: "input_audio_buffer.commit" });
    },
    mute(muted) {
      session.mute(muted);
    },
    close() {
      closed = true;
      session.close();
    },
  };
}
