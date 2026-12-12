import { vi } from "vitest";

import type { VoiceAgentGrant } from "@/lib/interview/api";
import type { VoiceEvents, VoiceHandlers, VoiceSession, VoiceSessionFactory } from "@/lib/interview/realtime-session";
import type { HistoryItem } from "@/lib/interview/voice-agent";

/**
 * A stand-in for the SDK voice session. Tests play the agent's side: speak,
 * hear the candidate, call tools, drop the connection.
 */
export class FakeVoice {
  grant: VoiceAgentGrant | null = null;
  handlers!: VoiceHandlers;
  events: Partial<VoiceEvents> = {};
  history: HistoryItem[] = [];
  connectError: Error | null = null;
  private n = 0;

  session = {
    connect: vi.fn(async () => {
      if (this.connectError) throw this.connectError;
    }),
    say: vi.fn<VoiceSession["say"]>(),
    sendText: vi.fn<VoiceSession["sendText"]>((text) => {
      this.push({ itemId: this.id(), type: "message", role: "user", status: "completed", content: [{ type: "input_text", text }] });
    }),
    interrupt: vi.fn(),
    mute: vi.fn<VoiceSession["mute"]>(),
    close: vi.fn(),
  } satisfies VoiceSession;

  factory: VoiceSessionFactory = (grant, handlers, events) => {
    this.grant = grant;
    this.handlers = handlers;
    this.events = events;
    return this.session;
  };

  private id() {
    return `item_${++this.n}`;
  }

  private push(item: HistoryItem) {
    this.history = [...this.history, item];
    this.events.history?.(this.history);
  }

  private update(itemId: string, change: (item: HistoryItem) => HistoryItem) {
    this.history = this.history.map((i) => (i.itemId === itemId ? change(i) : i));
    this.events.history?.(this.history);
  }

  /** The interviewer says a line (its transcript arrives complete). */
  agentSays(text: string) {
    this.events.agentSpeaking?.(true);
    this.push({ itemId: this.id(), type: "message", role: "assistant", status: "completed", content: [{ type: "output_audio", transcript: text }] });
  }

  agentStops() {
    this.events.agentSpeaking?.(false);
  }

  /** The candidate starts speaking: the line exists before its transcript. Returns its id. */
  candidateStarts(): string {
    const id = this.id();
    this.events.candidateSpeaking?.(true);
    this.push({ itemId: id, type: "message", role: "user", status: "completed", content: [{ type: "input_audio", transcript: null }] });
    return id;
  }

  /** The transcript for a candidate line arrives. */
  transcribed(id: string, text: string) {
    this.events.candidateSpeaking?.(false);
    this.update(id, (i) => ({ ...i, content: [{ type: "input_audio", transcript: text }] }));
  }

  /** The candidate says a whole line. */
  candidateSays(text: string) {
    this.transcribed(this.candidateStarts(), text);
  }
}
