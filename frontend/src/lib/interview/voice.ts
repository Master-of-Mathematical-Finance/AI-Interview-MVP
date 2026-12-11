/**
 * The voice connection, behind a small interface so the interview screen can
 * be tested without WebRTC. `createRealtimeVoice` is the real implementation.
 */
import type { HistoryItem } from "./turns";

export interface VoiceConfig {
  clientSecret: string;
  model: string;
  instructions: string;
  voice: string;
  microphone: MediaStream;
}

export interface VoiceHandlers {
  onHistory(history: readonly HistoryItem[]): void;
  onInterviewerSpeaking(speaking: boolean): void;
  onError(error: unknown): void;
}

export interface VoiceSession {
  mute(muted: boolean): void;
  close(): void;
}

export type ConnectVoice = (config: VoiceConfig, handlers: VoiceHandlers) => Promise<VoiceSession>;

export const createRealtimeVoice: ConnectVoice = async (config, handlers) => {
  // Loaded on demand: the SDK touches browser-only APIs.
  const { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeSession } = await import("@openai/agents-realtime");

  // The SDK re-sends the agent's instructions and voice on connect, so they
  // must be the backend's interviewer, not SDK defaults.
  const agent = new RealtimeAgent({
    name: "Interviewer",
    instructions: config.instructions,
    voice: config.voice,
  });
  const session = new RealtimeSession(agent, {
    model: config.model,
    transport: new OpenAIRealtimeWebRTC({ mediaStream: config.microphone }),
    tracingDisabled: true,
  });

  session.on("history_updated", (history) => handlers.onHistory(history as HistoryItem[]));
  session.on("audio_start", () => handlers.onInterviewerSpeaking(true));
  session.on("audio_stopped", () => handlers.onInterviewerSpeaking(false));
  session.on("audio_interrupted", () => handlers.onInterviewerSpeaking(false));
  session.on("error", (event) => handlers.onError(event.error));

  await session.connect({ apiKey: config.clientSecret });

  return {
    mute: (muted) => session.mute(muted),
    close: () => {
      session.close();
      config.microphone.getTracks().forEach((track) => track.stop());
    },
  };
};
