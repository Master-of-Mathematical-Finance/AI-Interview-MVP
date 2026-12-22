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

import { ApiError } from "@/lib/api";

import type { BoardKind, VoiceAgentSetup } from "./api";
import {
  END_INTERVIEW_TOOL,
  EXPLAINING_ANSWER_TOOL,
  SHOW_POINT_TOOL,
  GO_TO_QUESTION_TOOL,
  NEXT_QUESTION_TOOL,
  ONLY_ASKED,
  sessionConfig,
  type HistoryItem,
  type MoveReason,
} from "./voice-agent";

/** Which model response asked for a tool (from `responseStarted`). */

/** Marks the replies the app asks for (`response.create`): the server echoes it on `response.created`. */
const APP_RESPONSE_KEY = "requested_by";
const APP_RESPONSE = { metadata: { [APP_RESPONSE_KEY]: "interview_app" } };
// The SDK asks for a reply on its own once a tool's result is sent: tagged, so
// it isn't taken for the server's reply to the candidate's speech.
const CONTINUATION = { metadata: { [APP_RESPONSE_KEY]: "tool_result" } };
// The latest app message a reply the app asked for answers, one the server had by then (confirmed).
const AFTER_MESSAGE_KEY = "after_message";
// The app's stamp for the request (`say`, `sendText`): the screen it was asked from.
const STAMP_KEY = "app_stamp";
// Marks a reply owed for requests asked from different screens (a typed answer,
// then a jump): it answers more than one screen, so it may not move this one.
const MIXED_KEY = "app_mixed";
export interface ToolCall {
  responseId?: string;
  /** The candidate's turn it answers only asked to move: it is no answer. */
  onlyAsked?: boolean;
}

/** What the agent's tools do; the call screen supplies them. */
export interface VoiceHandlers {
  nextQuestion(reason: MoveReason, call?: ToolCall): Promise<string>;
  /** `number` counts from 1, as the candidate does. */
  goToQuestion(number: number, call?: ToolCall): Promise<string>;
  endInterview(call?: ToolCall): Promise<string>;
  explainingAnswer(call?: ToolCall): Promise<string>;
  showPoint(kind: BoardKind, text: string, call?: ToolCall): Promise<string>;
  /**
   * The app's stamp (as for `say`) once a tool has run: the screen its result
   * leaves. The SDK's reply after the result comes back with it (`responseStarted`).
   */
  stamp?(): number;
}

/** An error the SDK reported. `fatal` unless it is one a live call shrugs off. */
export interface VoiceError {
  code?: string;
  message: string;
  fatal: boolean;
}

export interface VoiceEvents {
  /** The conversation so far (user and assistant messages, tool calls). */
  history(items: HistoryItem[]): void;
  /**
   * The interviewer's audio started (which response's, if known) or stopped;
   * `interrupted` when the candidate cut it off.
   */
  agentSpeaking(speaking: boolean, interrupted?: boolean, responseId?: string): void;
  /**
   * The candidate started or stopped speaking. `audioMs` is where in the call's
   * audio the server placed the start or end (its `audio_start_ms` / `audio_end_ms`).
   */
  candidateSpeaking(speaking: boolean, audioMs?: number): void;
  /**
   * The candidate began a turn (speech detected). Arrives before the turn's
   * history item and transcript, so the turn can be filed under the question
   * on screen when they started talking.
   */
  candidateTurn(itemId: string, audioStartMs?: number): void;
  /**
   * The browser is about to apply the server's answer (read just before): no
   * audio can flow before it has one, so the call's audio clock began no earlier.
   */
  answerApplied(at: number): void;
  /** A turn's transcript will never arrive (transcription failed). */
  transcriptFailed(itemId: string): void;
  /** A turn's words so far, as they are transcribed, before the line completes. */
  candidateDraft(itemId: string, text: string): void;
  /**
   * The model began a response; tool calls name the response they came from.
   * One the app asked for reports the latest app message it answers (one the
   * server had confirmed when it was asked for), and the
   * stamp the app gave the request (`say`, `sendText`), if it gave one, and
   * (`mixed`, passed only when true) whether it answers requests asked from
   * different screens, merged into one reply: its tool calls can't move the screen.
   */
  responseStarted(
    responseId: string,
    requested?: boolean,
    afterMessage?: number,
    stamp?: number,
    mixed?: boolean,
    continuation?: boolean,
  ): void;
  /** A response added a message (a spoken line) to the conversation. */
  responseItem(responseId: string, itemId: string): void;
  /** A response ended and nothing (more) of it will be heard: it failed, was cancelled or said nothing. */
  responseUnheard(responseId: string): void;
  /** A response's audio played to the end in the browser (`output_audio_buffer.stopped`). */
  responseAudioDone(responseId: string): void;
  disconnected(): void;
  error(error: VoiceError): void;
}

export interface VoiceSession {
  /** Opens the call (asks for the microphone). Rejects if it can't. */
  connect(): Promise<void>;
  /**
   * Tells the agent something as the app (a system message) and lets it respond.
   * With `received`, the reply is asked for once the server has the message,
   * once however many times it was sent (so the agent answers it once).
   * `received` runs once the server has the message (its `conversation.item.added`):
   * server events that arrive before it were sent before the server knew of
   * the message. Never assumed: unconfirmed after `APP_MESSAGE_ACK_MS`, the
   * message is sent again (as a new item); after `APP_MESSAGE_TRIES` sends the
   * call can't be steered, and it ends with a fatal error (`app_message_unconfirmed`).
   * Each message tells the agent the screen as it is now, so a newer one
   * supersedes it: once another has been said, an unconfirmed one is never
   * sent again (sent late, it would steer the agent back to an older screen).
   * The data channel is ordered, so once a newer message is confirmed the
   * server has handled every older one: those still unconfirmed are told then,
   * once, and let go. Closing lets every unconfirmed message go.
   * Returns the message's number: a reply the app asks for reports, through
   * `responseStarted`, the latest message it answers (a message's own reply
   * reports that message; a typed answer's, the latest confirmed one), and
   * `stamp` (a number that only grows: the app's own, such as the screen's
   * move count when it asked). Requests that wait for a reply under way are
   * answered by one reply, with the latest stamp.
   */
  say(appMessage: string, received?: () => void, stamp?: number): number;
  /**
   * The candidate's typed answer, as their own turn, under `itemId` (so the app
   * can file it before the server's copy shows up in the history). `stamp`, as
   * for `say`, comes back with its reply.
   */
  sendText(text: string, itemId: string, stamp?: number): void;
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

/** How long `say` waits for the server to confirm a message before sending it again. */
export const APP_MESSAGE_ACK_MS = 3000;
/** How many times `say` sends a message the server doesn't confirm. */
export const APP_MESSAGE_TRIES = 3;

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
 * Server errors a live call shrugs off: cancelling or committing when there is
 * nothing to cancel or commit (an interrupt races the end of a reply), or asking
 * for a reply while one is under way.
 */
/**
 * A commit `endTurn` sent that the server refused as empty (say, under its
 * 100 ms minimum: the turn had only just begun) is sent again after this long,
 * as audio keeps flowing (silence, once muted), at most `COMMIT_RETRIES` times,
 * unless the server commits the turn meanwhile (its VAD may).
 */
export const COMMIT_RETRY_MS = 250;
export const COMMIT_RETRIES = 2;

const BENIGN_CODES = new Set([
  "response_cancel_not_active",
  "conversation_already_has_active_response",
  "input_audio_buffer_commit_empty",
]);

/** The SDK's `error` event as a `VoiceError`. Its payload is `{ type: "error", error }`. */
export function voiceError(event: unknown): VoiceError {
  const inner = (event as { error?: unknown } | null)?.error ?? event;
  // A Realtime API error event: { type: "error", error: { type, code, message } }.
  const server =
    inner && typeof inner === "object" && (inner as { type?: unknown }).type === "error"
      ? ((inner as { error?: { code?: unknown; message?: unknown } }).error ?? {})
      : null;
  if (server) {
    const code = typeof server.code === "string" ? server.code : undefined;
    return { code, message: message(server), fatal: !code || !BENIGN_CODES.has(code) };
  }
  // The model called a tool that doesn't exist: the SDK has already told it so.
  const modelSlip = inner instanceof Error && inner.name === "ModelBehaviorError";
  return { message: message(inner), fatal: !modelSlip };
}

/** The offers about to be posted, the headers to add to each, and the status of one our API refused. */
type Offer = { url: string; headers: VoiceAgentSetup["headers"]; refused?: number };
const offers = new Set<Offer>();

/** Has `fetch` add the headers of any offer in `offers`; returns what puts it back. */
function wrapFetch(): () => void {
  const plain = globalThis.fetch;
  const withHeaders: typeof fetch = async (input, init) => {
    const offer = init?.method === "POST" && [...offers].find(({ url }) => url === String(input));
    if (!offer) return plain(input, init);
    const headers = { ...(init?.headers as Record<string, string>), ...offer.headers() };
    const response = await plain(input, { ...init, headers });
    if (!response.ok) offer.refused = response.status;
    return response;
  };
  globalThis.fetch = withHeaders;
  return () => {
    if (globalThis.fetch === withHeaders) globalThis.fetch = plain;
  };
}
let unwrapFetch = () => {};

const droppedError = () => new DOMException("The voice connection dropped while connecting", "NetworkError");

/**
 * The SDK posts its offer with the global `fetch` and has no way to add a
 * header, so while any call connects, `fetch` adds ours to that one request.
 * Every other request goes through untouched. `failure` is why connecting
 * failed; an offer our API refused has its status, which the SDK only puts in a
 * message.
 */
class OfferWithHeaders extends OpenAIRealtimeWebRTC {
  failure: unknown = null;

  constructor(
    private setup: VoiceAgentSetup,
    options: ConstructorParameters<typeof OpenAIRealtimeWebRTC>[0],
  ) {
    super(options);
  }

  async connect(options: Parameters<OpenAIRealtimeWebRTC["connect"]>[0]) {
    const offer: Offer = { url: new URL(this.setup.callUrl).href, headers: this.setup.headers };
    if (!offers.size) unwrapFetch = wrapFetch();
    offers.add(offer);
    try {
      await super.connect(options);
    } catch (error) {
      this.failure = offer.refused ? new ApiError(offer.refused, "Our API refused the voice call") : error;
      throw this.failure;
    } finally {
      offers.delete(offer);
      if (!offers.size) unwrapFetch();
    }
  }
}

/**
 * The SDK's WebRTC transport, pointed at our API instead of OpenAI: the offer
 * goes to `callUrl` with the student's own sign-in token, and our server opens
 * the call. `useInsecureApiKey` only lifts the SDK's check that the bearer is an
 * OpenAI ephemeral key (`ek_…`): it is not an OpenAI key.
 */
function ourServerWebRtc(
  setup: VoiceAgentSetup,
  onConnection?: (pc: RTCPeerConnection) => void,
): RealtimeTransportLayer {
  return new OfferWithHeaders(setup, {
    baseUrl: setup.callUrl,
    useInsecureApiKey: true,
    // The SDK opens the microphone and adds it to the connection: hand the connection on
    // (applying the answer shows when audio can first flow).
    changePeerConnection(peerConnection) {
      onConnection?.(peerConnection);
      return peerConnection;
    },
  });
}

/**
 * The real voice session: the Agents SDK's `RealtimeAgent` in a `RealtimeSession`,
 * over WebRTC through our API unless a transport is given (tests use the SDK's
 * WebSocket one).
 */
export function createRealtimeVoiceSession(
  transport: (
    setup: VoiceAgentSetup,
    onConnection?: (pc: RTCPeerConnection) => void,
  ) => RealtimeTransportLayer = ourServerWebRtc,
): VoiceSessionFactory {
  return (setup, handlers, events) => {
    const watch = (pc: RTCPeerConnection) => {
      // No audio flows before the answer is applied: the time read just before
      // is a bound on when the call's audio began that needs no allowance for
      // a late event (a state-change event can be dispatched any time later).
      const apply = pc.setRemoteDescription.bind(pc);
      let reported = false;
      pc.setRemoteDescription = ((description: RTCSessionDescriptionInit) => {
        if (!reported && description?.type === "answer") {
          reported = true;
          events.answerApplied?.(performance.now());
        }
        return apply(description);
      }) as RTCPeerConnection["setRemoteDescription"];
    };
    return openSession(setup, handlers, events, transport(setup, watch));
  };
}

export const realtimeVoiceSession: VoiceSessionFactory = createRealtimeVoiceSession();

/** The response a tool call came from: the realtime SDK passes its transport event as `toolCall`. */
function toolCall(details: unknown): ToolCall {
  const responseId = (details as { toolCall?: { responseId?: unknown } } | undefined)?.toolCall?.responseId;
  return typeof responseId === "string" ? { responseId } : {};
}

function openSession(
  setup: VoiceAgentSetup,
  handlers: VoiceHandlers,
  events: Partial<VoiceEvents>,
  transport: RealtimeTransportLayer,
): VoiceSession {
  const config = sessionConfig(setup.session);
  // The stamp of the screen the latest tool result left: the SDK's reply after it answers that.
  let toolStamp: number | undefined;
  const stamped = async (result: Promise<string>) => {
    const output = await result;
    toolStamp = handlers.stamp?.();
    return output;
  };
  const onlyAsked = z.boolean().describe(ONLY_ASKED);
  const agent = new RealtimeAgent({
    name: "Interviewer",
    instructions: setup.session.instructions,
    voice: setup.session.audio?.output?.voice,
    tools: [
      tool({
        ...NEXT_QUESTION_TOOL,
        parameters: z.object({ reason: z.enum(["answered", "skipped"]), only_asked: onlyAsked }),
        execute: async ({ reason, only_asked }, _context, details) =>
          stamped(handlers.nextQuestion(reason, { ...toolCall(details), onlyAsked: only_asked })),
      }),
      tool({
        ...END_INTERVIEW_TOOL,
        parameters: z.object({}),
        execute: async (_input, _context, details) => stamped(handlers.endInterview(toolCall(details))),
      }),
      tool({
        ...EXPLAINING_ANSWER_TOOL,
        parameters: z.object({}),
        execute: async (_input, _context, details) => stamped(handlers.explainingAnswer(toolCall(details))),
      }),
      tool({
        ...SHOW_POINT_TOOL,
        parameters: z.object({ kind: z.enum(["hint", "point"]), text: z.string() }),
        execute: async ({ kind, text }, _context, details) =>
          stamped(handlers.showPoint(kind, text, toolCall(details))),
      }),
      tool({
        ...GO_TO_QUESTION_TOOL,
        parameters: z.object({ number: z.number().int(), only_asked: onlyAsked }),
        execute: async ({ number, only_asked }, _context, details) =>
          stamped(handlers.goToQuestion(number, { ...toolCall(details), onlyAsked: only_asked })),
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

  // Each turn's transcript so far, by item id, until its final transcript lands.
  const drafts = new Map<string, string>();
  session.on("history_updated", (history: RealtimeItem[]) => {
    for (const item of history) {
      const done =
        item.type === "message" &&
        item.role === "user" &&
        item.content.some((c) => c.type === "input_audio" && typeof c.transcript === "string");
      if (done) drafts.delete(item.itemId);
    }
    events.history?.(history as HistoryItem[]);
  });
  // A reply under way (created, not yet done), and whether one is still owed:
  // a reply asked for while another was under way is refused by the server
  // (`conversation_already_has_active_response`), so it is asked for again once
  // that one is done. Otherwise an app message (a skip, a jump, "ask again")
  // would be in the conversation but never answered.
  let responding = false;
  let owed = false;
  // What a reply asked for answers: the app's stamp (`say`, `sendText`) and the
  // latest app message the server has that it answers. A message awaiting its
  // confirmation isn't one: a reply asked for meanwhile (to a typed answer)
  // never claims it, however late it starts. For the reply owed, and for the
  // latest asked for (asked again if the server refuses it). Requests merged
  // into one reply take the latest of each: that reply answers them all. Merged
  // from different screens' stamps, it is `mixed`: it may answer the earlier
  // screen's input (a typed answer) while the later one is shown, so its tool
  // calls are refused rather than applied to the screen it didn't answer.
  // `typed` when it asks for a reply to a typed answer: an app message's ask is
  // superseded once a newer message is said (its reply would read out a screen
  // already gone), a typed answer's never is.
  type Ask = { stamp?: number; message: number; mixed?: boolean; typed?: boolean };
  let owedAsk: Ask | undefined;
  // Requests sent and not yet answered by the server, oldest first: it takes or
  // refuses them in order, so a refusal is the oldest's, with its own stamp.
  // `null` is the SDK's own request after a tool's result.
  const outstanding: (Ask | null)[] = [];
  // The latest app message the server has (confirmed, or sent without waiting).
  let heard = 0;
  const later = (a?: number, b?: number) => (a === undefined ? b : b === undefined ? a : Math.max(a, b));
  const merge = (a: Ask | undefined, b: Ask): Ask => {
    if (!a) return b;
    const mixed = a.mixed || b.mixed || (a.stamp !== undefined && b.stamp !== undefined && a.stamp !== b.stamp);
    const typed = a.typed || b.typed;
    return {
      stamp: later(a.stamp, b.stamp),
      message: Math.max(a.message, b.message),
      ...(mixed ? { mixed } : {}),
      ...(typed ? { typed } : {}),
    };
  };
  const requestReply = (ask: Ask) => {
    owed = false;
    owedAsk = undefined;
    outstanding.push(ask);
    const metadata: Record<string, string> = { ...APP_RESPONSE.metadata, [AFTER_MESSAGE_KEY]: String(ask.message) };
    if (ask.stamp !== undefined) metadata[STAMP_KEY] = String(ask.stamp);
    if (ask.mixed) metadata[MIXED_KEY] = "1";
    const response = { metadata };
    if (session.transport.requestResponse) session.transport.requestResponse(response);
    else session.transport.sendEvent({ type: "response.create", response });
  };
  // Asked for once the reply under way is done, if one is.
  const askReply = (ask: Ask) => {
    if (!responding) return requestReply(ask);
    owed = true;
    owedAsk = merge(owedAsk, ask);
  };
  // The SDK's own requests for a reply (after a tool's result) pass no response:
  // tagged, with the stamp of the screen the result left, and queued with the app's.
  const sdkTransport = session.transport as { requestResponse?: (response?: unknown) => void };
  if (sdkTransport.requestResponse) {
    const request = sdkTransport.requestResponse.bind(sdkTransport);
    sdkTransport.requestResponse = (response?: unknown) => {
      if (response !== undefined) return request(response);
      outstanding.push(null);
      request(
        toolStamp === undefined
          ? CONTINUATION
          : { metadata: { ...CONTINUATION.metadata, [STAMP_KEY]: String(toolStamp) } },
      );
    };
  }
  // The commit `endTurn` sent, until the server commits the buffer: retried if refused as empty.
  let committing: { retries: number; timer?: ReturnType<typeof setTimeout> } | undefined;
  const commitTaken = () => {
    if (committing) clearTimeout(committing.timer);
    committing = undefined;
  };
  session.on("error", (e) => {
    const error = voiceError(e);
    if (error.code === "input_audio_buffer_commit_empty" && committing) {
      const c = committing;
      if (c.retries > 0 && !closed) {
        c.retries -= 1;
        clearTimeout(c.timer);
        c.timer = setTimeout(() => {
          if (committing === c && !closed) session.transport.sendEvent({ type: "input_audio_buffer.commit" });
        }, COMMIT_RETRY_MS);
      } else commitTaken();
    }
    if (error.code === "conversation_already_has_active_response") {
      const refused = outstanding.shift();
      // The SDK's request after a tool's result: the reply under way goes on
      // from the result, so none is owed for it.
      if (refused !== null) {
        owed = true;
        // An app message's request refused after a newer message was said: the
        // newer one's reply covers it.
        if (refused && (refused.typed || refused.message >= messages)) owedAsk = merge(owedAsk, refused);
        else if (refused && !owedAsk) owed = false;
      }
    }
    // While connecting, the SDK also reports why connecting failed: `connect()` says so itself.
    const fromServer = (e as { error?: { type?: unknown } } | null)?.error?.type === "error";
    if (dropWhileConnecting && !fromServer) return;
    events.error?.(error);
  });
  let speaking = false;
  // App messages the server hasn't confirmed yet, by item id: which message each
  // is, and what to do once it is confirmed. A message's sends share one entry:
  // the server confirming any of them (an earlier one, late) confirms it.
  const unconfirmed = new Map<string, { message: number; confirm: (itemId?: string) => void; stop: () => void }>();
  // Copies of a message already confirmed under another send's id: one that
  // shows up after all is deleted from the conversation, so the agent has it once.
  const copies = new Set<string>();
  let said = 0;
  // How many app messages have been said: only the latest is ever sent again.
  let messages = 0;
  session.on("transport_event", (event) => {
    const id = (event as { item_id?: string }).item_id;
    if (event.type === "conversation.item.added" || event.type === "conversation.item.created") {
      const itemId = (event as { item?: { id?: string } }).item?.id;
      const confirmed = itemId ? unconfirmed.get(itemId) : undefined;
      if (itemId && copies.delete(itemId)) {
        session.transport.sendEvent({ type: "conversation.item.delete", item_id: itemId });
      } else if (confirmed) {
        // The server has handled every older message by now (the channel is
        // ordered): those still waiting were superseded by this one, which
        // describes the screen as it is. Told too, in order, and let go.
        for (const older of [...unconfirmed.values()]) if (older.message < confirmed.message) older.confirm();
        confirmed.confirm(itemId);
      }
    } else if (event.type === "input_audio_buffer.committed") {
      commitTaken();
    } else if (event.type === "input_audio_buffer.speech_started") {
      speaking = true;
      // When the speech began, in ms of the call's audio (the server's `audio_start_ms`).
      const startMs = (event as { audio_start_ms?: number }).audio_start_ms;
      if (id) events.candidateTurn?.(id, typeof startMs === "number" ? startMs : undefined);
      events.candidateSpeaking?.(true, typeof startMs === "number" ? startMs : undefined);
    } else if (event.type === "input_audio_buffer.speech_stopped") {
      speaking = false;
      const endMs = (event as { audio_end_ms?: number }).audio_end_ms;
      events.candidateSpeaking?.(false, typeof endMs === "number" ? endMs : undefined);
    } else if (event.type === "response.done") {
      responding = false;
      // A reply that failed (not one cut short by an interruption: that is
      // "cancelled") leaves the candidate waiting for an interviewer who won't
      // speak: reported like any other server error.
      const response = (
        event as { response?: { id?: string; status?: string; status_details?: unknown; output?: unknown[] } }
      ).response;
      // One that is complete is heard, or goes on after its tool call's result.
      if (response?.id && (response.status !== "completed" || response.output?.length === 0))
        events.responseUnheard?.(response.id);
      if (response?.status === "failed") {
        const details = response.status_details as { error?: unknown } | undefined;
        // As the SDK's error event carries a server error: { type: "error", error }.
        const failure = voiceError({ error: { type: "error", error: details?.error ?? {} } });
        events.error?.({
          code: failure.code ?? "response_failed",
          message: failure.code ? failure.message : "The voice interviewer's reply failed",
          fatal: failure.fatal,
        });
      }
      if (owed) requestReply(owedAsk ?? { message: heard });
    } else if (event.type === "response.created") {
      responding = true;
      const response = (event as { response?: { id?: string; metadata?: Record<string, unknown> | null } }).response;
      // The app asked for it (an app message or a typed answer), or the server
      // began it on its own, in reply to the candidate's speech.
      const requested = response?.metadata?.[APP_RESPONSE_KEY] === APP_RESPONSE.metadata[APP_RESPONSE_KEY];
      const continuation = response?.metadata?.[APP_RESPONSE_KEY] === CONTINUATION.metadata[APP_RESPONSE_KEY];
      // Taken: no longer the one a refusal would be.
      if (requested || continuation) outstanding.shift();
      const after = Number(response?.metadata?.[AFTER_MESSAGE_KEY]);
      const stamp = response?.metadata?.[STAMP_KEY];
      const stamped = (requested || continuation) && typeof stamp === "string" && stamp !== "" ? Number(stamp) : NaN;
      const mixed = requested && response?.metadata?.[MIXED_KEY] === "1";
      if (response?.id && continuation)
        events.responseStarted?.(
          response.id,
          false,
          undefined,
          Number.isInteger(stamped) ? stamped : undefined,
          false,
          true,
        );
      else if (response?.id)
        events.responseStarted?.(
          response.id,
          requested,
          requested && Number.isInteger(after) ? after : undefined,
          Number.isInteger(stamped) ? stamped : undefined,
          ...(mixed ? [true] : []),
        );
    } else if (event.type === "response.output_item.added") {
      const { response_id: responseId, item } = event as {
        response_id?: string;
        item?: { id?: string; type?: string };
      };
      if (responseId && item?.id && item.type === "message") events.responseItem?.(responseId, item.id);
    } else if (event.type === "output_audio_buffer.started") {
      // What the browser plays, as the server tells it: over WebRTC the SDK never
      // reports audio starting, and its `audio_stopped` is when the reply was
      // written, not heard.
      events.agentSpeaking?.(true, false, (event as { response_id?: string }).response_id);
    } else if (event.type === "output_audio_buffer.cleared") {
      events.agentSpeaking?.(false, true);
    } else if (event.type === "output_audio_buffer.stopped") {
      events.agentSpeaking?.(false);
      const responseId = (event as { response_id?: string }).response_id;
      if (responseId) events.responseAudioDone?.(responseId);
    } else if (event.type === "conversation.item.input_audio_transcription.failed") {
      if (id) {
        drafts.delete(id);
        events.transcriptFailed?.(id);
      }
    } else if (event.type === "conversation.item.input_audio_transcription.delta") {
      const { delta } = event as { delta?: string };
      if (id && delta) {
        const text = `${drafts.get(id) ?? ""}${delta}`;
        drafts.set(id, text);
        events.candidateDraft?.(id, text);
      }
    }
  });

  let closed = false;
  // While connecting: fails the connect if the connection drops before it is up
  // (speech may flow by then, and the SDK's connect may never settle).
  let dropWhileConnecting: (() => void) | null = null;
  // A drop before the connection is live, recorded whatever the race: the SDK's
  // connect may have settled first, its continuation still to run.
  let droppedConnecting = false;
  let live = false;
  // Listened to from the start: a drop is never missed, however early.
  session.transport.on("connection_change", (status) => {
    if (status !== "disconnected" || closed) return;
    if (dropWhileConnecting) {
      droppedConnecting = true;
      dropWhileConnecting();
    } else if (live) events.disconnected?.();
  });
  return {
    async connect() {
      const dropped = new Promise<never>((_, reject) => {
        dropWhileConnecting = () => reject(droppedError());
      });
      dropped.catch(() => {});
      try {
        await Promise.race([session.connect({ apiKey: setup.token }), dropped]);
        if (droppedConnecting) throw droppedError();
      } catch (error) {
        // The SDK closes the connection before it says why connecting failed: that is the reason, not the drop.
        await new Promise((r) => setTimeout(r));
        throw (transport instanceof OfferWithHeaders && transport.failure) || error;
      } finally {
        dropWhileConnecting = null;
      }
      live = true;
    },
    say(appMessage, received, stamp) {
      let tries = 0;
      const message = ++messages;
      // A reply still owed to an earlier app message would read out a screen
      // that is gone: this message's own reply replaces it. One owed to a
      // typed answer stays.
      if (owedAsk && !owedAsk.typed) {
        owedAsk = undefined;
        owed = false;
      }
      // Every send's item id, and the latest send's retry timer.
      const ids: string[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      let confirmed = false;
      const entry = {
        message,
        confirm: (itemId?: string) => {
          if (confirmed) return;
          confirmed = true;
          for (const id of ids) {
            unconfirmed.delete(id);
            if (id !== itemId) copies.add(id);
          }
          clearTimeout(timer);
          // The reply is asked for once the server has the message, and once
          // only: never with a send it may yet confirm under another id, so a
          // resend can't make the agent answer twice. One superseded by a newer
          // message needs none, whether it is let go by the newer one's
          // confirmation (no id of its own) or confirmed itself after the newer
          // one was sent: the newer one's reply covers it, and a reply to it
          // would read out a screen that is already gone.
          heard = Math.max(heard, message);
          if (itemId !== undefined && message === messages) askReply({ stamp, message });
          received?.();
        },
        stop: () => clearTimeout(timer),
      };
      const send = () => {
        tries += 1;
        // Our own item id, so the server's confirmation can be recognised.
        const itemId = `app_${++said}_${Math.random().toString(36).slice(2, 10)}`;
        if (received) {
          ids.push(itemId);
          unconfirmed.set(itemId, entry);
          timer = setTimeout(() => {
            if (closed || confirmed) return;
            // Superseded by a newer message: never sent again. It waits for a
            // confirmation of its own or a newer one's, or for the call to close.
            if (message !== messages) return;
            // Not confirmed yet: the server may not have it. Sent again, until it
            // does; a confirmation of an earlier send still counts when it comes.
            if (tries < APP_MESSAGE_TRIES) send();
            else
              events.error?.({
                code: "app_message_unconfirmed",
                message: "The voice agent didn't confirm the app's message",
                fatal: true,
              });
          }, APP_MESSAGE_ACK_MS);
        }
        session.transport.sendEvent({
          type: "conversation.item.create",
          item: { id: itemId, type: "message", role: "system", content: [{ type: "input_text", text: appMessage }] },
        });
        // Awaiting confirmation: its reply is asked for then (above).
        if (!received) {
          heard = Math.max(heard, message);
          askReply({ stamp, message });
        }
      };
      send();
      return message;
    },
    sendText(text, itemId, stamp) {
      session.transport.sendEvent({
        type: "conversation.item.create",
        item: { id: itemId, type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
      askReply({ stamp, message: heard, typed: true });
    },
    interrupt() {
      session.interrupt();
    },
    endTurn() {
      if (!speaking) return;
      speaking = false;
      commitTaken();
      committing = { retries: COMMIT_RETRIES };
      session.transport.sendEvent({ type: "input_audio_buffer.commit" });
    },
    mute(muted) {
      session.mute(muted);
    },
    close() {
      closed = true;
      commitTaken();
      for (const { stop } of unconfirmed.values()) stop();
      unconfirmed.clear();
      session.close();
    },
  };
}
