import { vi } from "vitest";

import type { VoiceAgentSetup } from "@/lib/interview/api";
import type {
  ToolCall,
  VoiceEvents,
  VoiceHandlers,
  VoiceSession,
  VoiceSessionFactory,
} from "@/lib/interview/realtime-session";
import type { HistoryItem } from "@/lib/interview/voice-agent";

/**
 * A stand-in for the SDK voice session. Tests play the agent's side: speak,
 * hear the candidate, call tools, drop the connection.
 */
export class FakeVoice {
  setup: VoiceAgentSetup | null = null;
  handlers!: VoiceHandlers;
  /** The app's stamp after the latest tool ran (as the real session reads it). */
  toolStamp?: number;
  events: Partial<VoiceEvents> = {};
  history: HistoryItem[] = [];
  /** How many app messages have been said. */
  said = 0;
  connectError: Error | null = null;
  /** The connection settles when this does (never, for an unanswered microphone prompt). */
  connectWaitsFor: Promise<void> | null = null;
  /** When the answer is applied while connecting (performance.now()), if it is reported. */
  answerAt: number | null = null;
  /** Without `answerAt`, whether the answer's application is reported at all (as the audio began). */
  reportsAnswer = true;
  /** Called while connecting, before the connection is up (say, to move a stubbed clock on). */
  whileConnecting: (() => void) | null = null;
  /** When the call's audio began, on the browser's clock (as the latest connect began). */
  private epoch = 0;
  /** Hold typed answers' history items until `releaseTyped` (else they show up at once). */
  holdTyped = false;
  private heldTyped: HistoryItem[] = [];
  /** Hold the server's confirmation of app messages until `confirmAppMessages` (else it is immediate). */
  holdAppMessages = false;
  private unconfirmed: (() => void)[] = [];
  private n = 0;

  session = {
    connect: vi.fn(async () => {
      this.epoch = performance.now();
      if (this.connectWaitsFor) await this.connectWaitsFor;
      this.whileConnecting?.();
      if (this.connectError) throw this.connectError;
      // Reported as the audio began, unless a test says otherwise: speech a
      // moment after a move then can't seem to predate it.
      if (this.answerAt !== null) this.events.answerApplied?.(this.answerAt);
      else if (this.reportsAnswer) this.events.answerApplied?.(this.epoch);
    }),
    say: vi.fn<VoiceSession["say"]>((_message, received) => {
      const message = ++this.said;
      if (!received) return message;
      if (this.holdAppMessages) this.unconfirmed.push(received);
      else received();
      return message;
    }),
    sendText: vi.fn<VoiceSession["sendText"]>((text, itemId) => {
      const item: HistoryItem = {
        itemId,
        type: "message",
        role: "user",
        status: "completed",
        content: [{ type: "input_text", text }],
      };
      if (this.holdTyped) this.heldTyped.push(item);
      else this.push(item);
    }),
    interrupt: vi.fn(),
    endTurn: vi.fn(),
    mute: vi.fn<VoiceSession["mute"]>(),
    close: vi.fn(),
  } satisfies VoiceSession;

  factory: VoiceSessionFactory = (setup, handlers, events) => {
    this.setup = setup;
    // A tool call always comes from a response: one a test doesn't name is a fresh one.
    // As the real session: the app's stamp is read once each tool has run.
    const stamped = async (result: Promise<string>) => {
      const output = await result;
      this.toolStamp = handlers.stamp?.();
      return output;
    };
    this.handlers = {
      nextQuestion: (reason, call) => stamped(handlers.nextQuestion(reason, this.from(call))),
      endInterview: (call) => stamped(handlers.endInterview(call ?? this.freshResponse())),
      explainingAnswer: (call) => stamped(handlers.explainingAnswer(call ?? this.freshResponse())),
      goToQuestion: (number, call) => stamped(handlers.goToQuestion(number, this.from(call))),
      showPoint: (kind, text, call) => stamped(handlers.showPoint(kind, text, call ?? this.freshResponse())),
    };
    this.events = events;
    return this.session;
  };

  private from(call?: ToolCall): ToolCall {
    return call && (call.responseId || !("onlyAsked" in call)) ? call : { ...this.freshResponse(), ...call };
  }

  /** The held typed answers show up in the history now. */
  releaseTyped() {
    const held = this.heldTyped;
    this.heldTyped = [];
    held.forEach((item) => this.push(item));
  }

  /** The server confirms the app messages it was sent (in order). */
  confirmAppMessages() {
    const pending = this.unconfirmed;
    this.unconfirmed = [];
    pending.forEach((received) => received());
  }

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
  agentSays(text: string, responseId?: string) {
    this.events.agentSpeaking?.(true, false, responseId);
    const itemId = this.id();
    if (responseId) this.events.responseItem?.(responseId, itemId);
    this.push({
      itemId,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: text }],
    });
  }

  /** A response's spoken line begins; its transcript comes later (`agentLineDone`). */
  agentLineStarts(responseId: string): string {
    this.events.agentSpeaking?.(true, false, responseId);
    const itemId = this.id();
    this.events.responseItem?.(responseId, itemId);
    this.push({
      itemId,
      type: "message",
      role: "assistant",
      status: "in_progress",
      content: [{ type: "output_audio", transcript: null }],
    });
    return itemId;
  }

  /** The server names a response's new line (`response.output_item.added`); the history doesn't have it yet. */
  agentLineAnnounced(responseId: string): string {
    const itemId = this.id();
    this.events.responseItem?.(responseId, itemId);
    return itemId;
  }

  /** A line announced earlier shows up in the history, complete. */
  agentLineShows(itemId: string, text: string) {
    this.events.agentSpeaking?.(true);
    this.push({
      itemId,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_audio", transcript: text }],
    });
  }

  /** A line still being spoken: the history has its transcript so far. */
  agentLineSoFar(itemId: string, text: string) {
    this.update(itemId, (i) => ({
      ...i,
      status: "in_progress",
      content: [{ type: "output_audio", transcript: text }],
    }));
  }

  agentLineDone(itemId: string, text: string) {
    this.update(itemId, (i) => ({ ...i, status: "completed", content: [{ type: "output_audio", transcript: text }] }));
  }

  agentStops() {
    this.events.agentSpeaking?.(false);
  }

  /** A response's audio finished playing in the browser. */
  audioDone(responseId: string) {
    this.events.responseAudioDone?.(responseId);
  }

  /** The interviewer gives a whole reply: the response starts, is spoken, and plays to the end. */
  agentReplies(responseId: string, text: string) {
    this.responds(responseId);
    this.agentSays(text, responseId);
    this.agentStops();
    this.audioDone(responseId);
  }

  /** The interviewer says a whole reply the app asked for (a goodbye, an app message, a typed answer). */
  appReplies(responseId: string, text: string, afterMessage = this.said) {
    this.respondsToApp(responseId, afterMessage);
    this.agentSays(text, responseId);
    this.agentStops();
    this.audioDone(responseId);
  }

  /** The candidate talks over the interviewer, cutting its audio off. */
  agentInterrupted() {
    this.events.agentSpeaking?.(false, true);
  }

  /**
   * The candidate starts speaking. As with the real API, only the speech-start
   * event (with the turn's item id) arrives now; the history item comes when
   * the turn is committed (`candidateStops`), the transcript later still.
   */
  candidateStarts(audioStartMs?: number): string {
    // As the server reports it: by default the speech began just now, on the
    // call's audio clock (which began as the call connected).
    // Unrounded: speech reported as beginning just now never seems to predate
    // what the screen showed a moment ago.
    const at = audioStartMs ?? Math.max(0, performance.now() - this.epoch);
    const id = this.id();
    this.events.candidateTurn?.(id, at);
    this.events.candidateSpeaking?.(true, at);
    return id;
  }

  /** Speech the server reports without a place in the call's audio (no `audio_start_ms`). */
  candidateStartsUntimed(): string {
    const id = this.id();
    this.events.candidateTurn?.(id, undefined);
    this.events.candidateSpeaking?.(true, undefined);
    return id;
  }

  /**
   * The turn is committed: its history item appears, without a transcript yet.
   * `audioEndMs` is where the server places the speech's end in the call's audio.
   */
  candidateStops(id: string, audioEndMs?: number) {
    this.events.candidateSpeaking?.(false, audioEndMs);
    if (this.history.some((i) => i.itemId === id)) return;
    this.push({
      itemId: id,
      type: "message",
      role: "user",
      status: "completed",
      content: [{ type: "input_audio", transcript: null }],
    });
  }

  /** The transcript for a candidate line arrives. */
  transcribed(id: string, text: string) {
    this.candidateStops(id);
    this.update(id, (i) => ({ ...i, content: [{ type: "input_audio", transcript: text }] }));
  }

  /** Transcription of a turn failed: its transcript never comes. */
  transcriptionFails(id: string) {
    this.candidateStops(id);
    this.events.transcriptFailed?.(id);
  }

  /** Part of a turn's transcript arrives (the SDK passes the text so far). */
  heard(id: string, textSoFar: string) {
    this.events.candidateDraft?.(id, textSoFar);
  }

  /** A response the model starts now, for a tool call a test makes without naming one. */
  private freshResponse(): ToolCall {
    const responseId = `tool_response_${(this.n += 1)}`;
    this.responds(responseId);
    return { responseId };
  }

  /** The model starts a response on its own, in reply to speech (tool calls name it). */
  responds(responseId: string) {
    this.events.responseStarted?.(responseId, false);
  }

  /** The model's response ends (failed, cancelled) and none of it will be heard. */
  respondsUnheard(responseId: string) {
    this.events.responseUnheard?.(responseId);
  }

  /**
   * The model continues on its own after a tool's result (the SDK asked for the
   * reply), stamped with the screen the latest tool's result left.
   */
  continues(responseId: string, stamp = this.toolStamp) {
    this.events.responseStarted?.(responseId, false, undefined, stamp, false, true);
  }

  /**
   * The model starts a response the app asked for (an app message or a typed
   * answer), asked for once `afterMessage` app messages had been said (by default, all so far),
   * with the `stamp` the app gave the request (none by default); `mixed` when
   * it answers requests from different screens, merged into one reply.
   */
  respondsToApp(responseId: string, afterMessage = this.said, stamp?: number, mixed?: boolean) {
    if (mixed) this.events.responseStarted?.(responseId, true, afterMessage, stamp, true);
    else this.events.responseStarted?.(responseId, true, afterMessage, stamp);
  }

  /** The candidate says a whole line. */
  candidateSays(text: string) {
    this.transcribed(this.candidateStarts(), text);
  }
}
