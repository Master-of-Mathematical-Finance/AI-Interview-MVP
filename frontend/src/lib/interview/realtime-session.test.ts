import { beforeEach, describe, expect, it, vi } from "vitest";

import { VOICE_SETUP } from "@/test/fake-interview";

type Listener = (...args: unknown[]) => void;

/** The SDK, recorded: what the wrapper builds and sends. */
const sdk = vi.hoisted(() => ({
  transports: [] as {
    baseUrl: string;
    useInsecureApiKey: boolean;
    changePeerConnection: (pc: unknown) => unknown;
  }[],
  agents: [] as {
    name: string;
    instructions: string;
    voice: string;
    tools: {
      name: string;
      parameters: unknown;
      execute: (a: unknown, context?: unknown, details?: unknown) => Promise<string>;
    }[];
  }[],
  sessions: [] as {
    agent: unknown;
    options: { model: string; config: unknown; tracingDisabled: boolean; transport: unknown };
    listeners: Record<string, Listener>;
    transportListeners: Record<string, Listener>;
    sent: unknown[];
    connect: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
    interrupt: ReturnType<typeof vi.fn>;
    mute: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    requested: number;
    requests: unknown[];
  }[],
}));

vi.mock("@openai/agents/realtime", () => {
  class RealtimeAgent {
    constructor(opts: (typeof sdk.agents)[number]) {
      sdk.agents.push(opts);
      Object.assign(this, opts);
    }
  }
  class RealtimeSession {
    listeners: Record<string, Listener> = {};
    transportListeners: Record<string, Listener> = {};
    sent: unknown[] = [];
    requested = 0;
    requests: unknown[] = [];
    connect = vi.fn(async () => {});
    sendMessage = vi.fn();
    interrupt = vi.fn();
    mute = vi.fn();
    close = vi.fn();
    transport = {
      sendEvent: (e: unknown) => this.sent.push(e),
      requestResponse: (response?: unknown) => {
        this.requested++;
        this.requests.push(response);
      },
      on: (name: string, fn: Listener) => (this.transportListeners[name] = fn),
    };
    constructor(
      public agent: unknown,
      public options: { model: string; config: unknown; tracingDisabled: boolean; transport: unknown },
    ) {
      sdk.sessions.push(this);
    }
    on(name: string, fn: Listener) {
      this.listeners[name] = fn;
    }
  }
  class OpenAIRealtimeWebRTC {
    constructor(public opts: (typeof sdk.transports)[number]) {
      sdk.transports.push(opts);
    }
  }
  const tool = (def: unknown) => def;
  return { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeSession, tool };
});

import {
  APP_MESSAGE_ACK_MS,
  APP_MESSAGE_TRIES,
  COMMIT_RETRIES,
  COMMIT_RETRY_MS,
  realtimeVoiceSession,
  voiceCallSupported,
} from "./realtime-session";
import { sessionConfig } from "./voice-agent";

function build() {
  const handlers = {
    nextQuestion: vi.fn(async () => "next"),
    endInterview: vi.fn(async () => "ended"),
    explainingAnswer: vi.fn(async () => "recorded"),
    showPoint: vi.fn(async () => "shown"),
    goToQuestion: vi.fn(async () => "gone"),
  };
  const events = {
    history: vi.fn(),
    agentSpeaking: vi.fn(),
    responseUnheard: vi.fn(),
    responseAudioDone: vi.fn(),
    responseItem: vi.fn(),
    candidateSpeaking: vi.fn(),
    candidateDraft: vi.fn(),
    candidateTurn: vi.fn(),
    answerApplied: vi.fn(),
    transcriptFailed: vi.fn(),
    disconnected: vi.fn(),
    error: vi.fn(),
    responseStarted: vi.fn(),
  };
  const voice = realtimeVoiceSession(VOICE_SETUP, handlers, events);
  return { voice, handlers, events, agent: sdk.agents.at(-1)!, session: sdk.sessions.at(-1)! };
}

describe("realtimeVoiceSession", () => {
  beforeEach(() => {
    sdk.transports.length = 0;
    sdk.agents.length = 0;
    sdk.sessions.length = 0;
  });

  it("builds the agent from the server's prompt and voice, with the interview tools", async () => {
    const { agent, handlers } = build();
    expect(agent.instructions).toBe(VOICE_SETUP.session.instructions);
    expect(agent.voice).toBe("marin");
    expect(agent.tools.map((t) => t.name)).toEqual([
      "next_question",
      "end_interview",
      "explaining_answer",
      "show_point",
      "go_to_question",
    ]);

    const [next, end, explaining, show, goTo] = agent.tools;
    const schema = next.parameters as { safeParse: (v: unknown) => { success: boolean } };
    expect(schema.safeParse({ reason: "answered", only_asked: false }).success).toBe(true);
    expect(schema.safeParse({ reason: "skipped", only_asked: true }).success).toBe(true);
    expect(schema.safeParse({ reason: "bored", only_asked: false }).success).toBe(false);

    await expect(next.execute({ reason: "skipped" })).resolves.toBe("next");
    expect(handlers.nextQuestion).toHaveBeenCalledWith("skipped", {});
    await expect(end.execute({})).resolves.toBe("ended");

    // The SDK passes the transport's tool-call event: its response id reaches the handlers.
    await next.execute(
      { reason: "answered", only_asked: false },
      {},
      { toolCall: { callId: "c1", responseId: "resp_7" } },
    );
    expect(handlers.nextQuestion).toHaveBeenLastCalledWith("answered", { responseId: "resp_7", onlyAsked: false });
    await end.execute({}, {}, { toolCall: { callId: "c2", responseId: "resp_8" } });
    expect(handlers.endInterview).toHaveBeenLastCalledWith({ responseId: "resp_8" });
    await expect(explaining.execute({}, {}, { toolCall: { callId: "c3", responseId: "resp_9" } })).resolves.toBe(
      "recorded",
    );
    expect(handlers.explainingAnswer).toHaveBeenLastCalledWith({ responseId: "resp_9" });
    const point = { kind: "point", text: "Condition on the first flip" };
    await expect(show.execute(point, {}, { toolCall: { callId: "c4", responseId: "resp_10" } })).resolves.toBe("shown");
    expect(handlers.showPoint).toHaveBeenLastCalledWith(point.kind, point.text, { responseId: "resp_10" });
    await expect(
      goTo.execute({ number: 2, only_asked: true }, {}, { toolCall: { callId: "c5", responseId: "resp_11" } }),
    ).resolves.toBe("gone");
    expect(handlers.goToQuestion).toHaveBeenLastCalledWith(2, { responseId: "resp_11", onlyAsked: true });
  });

  it("opens the session with the server's model and config, tracing off, over WebRTC through our API", async () => {
    const { voice, session } = build();
    expect(sdk.transports).toEqual([
      { baseUrl: VOICE_SETUP.callUrl, useInsecureApiKey: true, changePeerConnection: expect.any(Function) },
    ]);
    expect(session.options).toEqual({
      model: "gpt-realtime-2.1",
      config: sessionConfig(VOICE_SETUP.session),
      transport: expect.objectContaining({ opts: sdk.transports[0] }),
      tracingDisabled: true,
    });
    await voice.connect();
    // The bearer is the student's own sign-in token, fetched when the call starts.
    expect(session.connect).toHaveBeenCalledWith({ apiKey: VOICE_SETUP.token });
  });

  it("sends app messages as system items with their own ids, then asks for a response", () => {
    const { voice, session } = build();
    voice.say("[Interview app] hello");
    voice.say("[Interview app] again");
    expect(session.sent).toEqual([
      {
        type: "conversation.item.create",
        item: {
          id: expect.stringMatching(/^app_1_/),
          type: "message",
          role: "system",
          content: [{ type: "input_text", text: "[Interview app] hello" }],
        },
      },
      {
        type: "conversation.item.create",
        item: {
          id: expect.stringMatching(/^app_2_/),
          type: "message",
          role: "system",
          content: [{ type: "input_text", text: "[Interview app] again" }],
        },
      },
    ]);
    const ids = (session.sent as { item: { id: string } }[]).map((e) => e.item.id);
    expect(ids.every((id) => id.length <= 32)).toBe(true);
    expect(session.requested).toBe(2);
    // Each reply the app asks for is marked, so the server's echo tells it apart from a reply to speech,
    // with the latest app message said when it was asked for (the one it has seen).
    expect(session.requests).toEqual([
      { metadata: { requested_by: "interview_app", after_message: "1" } },
      { metadata: { requested_by: "interview_app", after_message: "2" } },
    ]);
  });

  it("returns each app message's number, and a typed answer's reply asked for before it carries an earlier one", () => {
    const { voice, session } = build();
    voice.sendText("A typed answer.", "typed_1"); // its reply is asked for before any app message
    expect(voice.say("[Interview app] wrap up")).toBe(1);
    expect(session.requests).toEqual([
      { metadata: { requested_by: "interview_app", after_message: "0" } },
      { metadata: { requested_by: "interview_app", after_message: "1" } },
    ]);
  });

  it("asks for an app message's reply once the reply under way is done", () => {
    const { voice, session } = build();
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_1" } });
    voice.say("[Interview app] skipped");
    expect(session.requested).toBe(0); // the server would refuse it now
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_1" } });
    expect(session.requested).toBe(1);
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_2" } });
    expect(session.requested).toBe(1); // asked for once
  });

  it("asks again for a reply the server refused because another was under way", () => {
    const { voice, session } = build();
    voice.say("[Interview app] jumped"); // the candidate's speech started a reply the app hasn't heard of yet
    expect(session.requested).toBe(1);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_auto" } });
    session.listeners.error({
      type: "error",
      error: {
        type: "error",
        error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
      },
    });
    expect(session.requested).toBe(1);
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_auto" } });
    expect(session.requested).toBe(2); // the app message gets its reply
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_app" } });
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_app" } });
    expect(session.requested).toBe(2);
  });

  it("a reply owed to an app message isn't asked for once a newer message is said; one owed to a typed answer is", () => {
    const { voice, session } = build();
    const lastCreate = () =>
      (
        session.sent.filter((e) => (e as { type: string }).type === "conversation.item.create").at(-1) as {
          item: { id: string };
        }
      ).item.id;
    const meta = () => (session.requests.at(-1) as { metadata: Record<string, string> }).metadata;
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_busy" } });
    voice.say("[Interview app] ask question 1 again", vi.fn(), 1);
    session.listeners.transport_event({ type: "conversation.item.added", item: { id: lastCreate() } }); // confirmed: its reply is owed
    voice.say("[Interview app] jumped to question 2", vi.fn(), 2); // sent, not confirmed yet
    const jump = lastCreate();
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_busy" } });
    expect(session.requested).toBe(0); // question 1's repeat is never asked for
    session.listeners.transport_event({ type: "conversation.item.added", item: { id: jump } });
    expect(session.requested).toBe(1); // the jump's own reply
    expect(meta()).toMatchObject({ app_stamp: "2", after_message: "2" });

    // A typed answer's owed reply survives a newer message.
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_jump", metadata: meta() } });
    voice.sendText("Typed on question 2.", "typed_1", 2);
    voice.say("[Interview app] jumped to question 3", vi.fn(), 3);
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_jump" } });
    expect(session.requested).toBe(2);
    expect(meta().app_stamp).toBe("2");
  });

  it("a refused request for an app message is not asked again once a newer message was said", () => {
    const { voice, session } = build();
    voice.say("[Interview app] ask question 1 again", undefined, 1); // asked for at once
    expect(session.requested).toBe(1);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_auto" } }); // the server's own reply
    voice.say("[Interview app] jumped to question 2", vi.fn(), 2); // awaiting confirmation
    const jump = (
      session.sent.filter((e) => (e as { type: string }).type === "conversation.item.create").at(-1) as {
        item: { id: string };
      }
    ).item.id;
    session.listeners.error({
      type: "error",
      error: {
        type: "error",
        error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
      },
    }); // the repeat's request is refused
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_auto" } });
    expect(session.requested).toBe(1); // question 1's repeat isn't asked for again
    session.listeners.transport_event({ type: "conversation.item.added", item: { id: jump } });
    expect(session.requested).toBe(2); // the jump's own reply
    expect((session.requests.at(-1) as { metadata: Record<string, string> }).metadata.app_stamp).toBe("2");
  });

  it("tells when the server has an app message, once, and never assumes it", () => {
    vi.useFakeTimers();
    try {
      const { voice, session } = build();
      const received = vi.fn();
      voice.say("[Interview app] hello", received);
      const { id } = (session.sent[0] as { item: { id: string } }).item;
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: "someone_else" } });
      expect(received).not.toHaveBeenCalled();
      session.listeners.transport_event({ type: "conversation.item.added", item: { id } });
      session.listeners.transport_event({ type: "conversation.item.added", item: { id } });
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS);
      expect(received).toHaveBeenCalledTimes(1);
      // Some API versions name the confirmation conversation.item.created.
      const created = vi.fn();
      voice.say("[Interview app] again", created);
      const again = (
        session.sent.filter((e) => (e as { type: string }).type === "conversation.item.create").at(-1) as {
          item: { id: string };
        }
      ).item.id;
      session.listeners.transport_event({ type: "conversation.item.created", item: { id: again } });
      expect(created).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends an unconfirmed app message again, and reports a fatal error if it is never confirmed", () => {
    vi.useFakeTimers();
    try {
      const { voice, session, events } = build();
      const unconfirmed = vi.fn();
      const items = () =>
        session.sent
          .filter((e) => (e as { type: string }).type === "conversation.item.create")
          .map((e) => (e as { item: { id: string; content: { text: string }[] } }).item);
      voice.say("[Interview app] lost", unconfirmed);
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS);
      expect(unconfirmed).not.toHaveBeenCalled(); // never assumed
      expect(items()).toHaveLength(2); // sent again, as a new item
      expect(items()[1].content[0].text).toBe("[Interview app] lost");
      expect(items()[1].id).not.toBe(items()[0].id);
      expect(session.requested).toBe(0); // no reply until the server has the message
      // The second's confirmation counts: the reply is asked for now, once.
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[1].id } });
      expect(unconfirmed).toHaveBeenCalledTimes(1);
      expect(session.requested).toBe(1);

      const lost = vi.fn();
      voice.say("[Interview app] gone", lost);
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS * APP_MESSAGE_TRIES);
      expect(lost).not.toHaveBeenCalled();
      expect(items().filter((i) => i.content[0].text === "[Interview app] gone")).toHaveLength(APP_MESSAGE_TRIES);
      expect(events.error).toHaveBeenCalledWith(
        expect.objectContaining({ code: "app_message_unconfirmed", fatal: true }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a confirmation of an earlier send that arrives after the resend still counts, once, and stops the retries", () => {
    vi.useFakeTimers();
    try {
      const { voice, session, events } = build();
      const received = vi.fn();
      const items = () =>
        session.sent
          .filter((e) => (e as { type: string }).type === "conversation.item.create")
          .map((e) => (e as { item: { id: string } }).item);
      voice.say("[Interview app] slow", received);
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS); // no confirmation yet: sent again
      expect(items()).toHaveLength(2);
      // The server had the first after all: its confirmation, a little late.
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[0].id } });
      expect(received).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS * APP_MESSAGE_TRIES);
      expect(items()).toHaveLength(2); // not sent a third time
      expect(events.error).not.toHaveBeenCalledWith(expect.objectContaining({ code: "app_message_unconfirmed" }));
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[1].id } });
      expect(received).toHaveBeenCalledTimes(1); // told once
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["the original's", 0, 1],
    ["the resend's", 1, 0],
  ])(
    "a late confirmation after a resend gets one reply, %s first, and the duplicate is taken out of the conversation",
    (_, first, second) => {
      vi.useFakeTimers();
      try {
        const { voice, session } = build();
        const items = () =>
          session.sent
            .filter((e) => (e as { type: string }).type === "conversation.item.create")
            .map((e) => (e as { item: { id: string } }).item);
        voice.say("[Interview app] The candidate is ready.", vi.fn());
        expect(session.requested).toBe(0); // asked for once the server has it
        vi.advanceTimersByTime(APP_MESSAGE_ACK_MS); // the confirmation is late: sent again
        expect(items()).toHaveLength(2);
        expect(session.requested).toBe(0);
        // The server had the original all along; either confirmation may be seen first.
        session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[first].id } });
        expect(session.requested).toBe(1);
        session.listeners.transport_event({
          type: "response.created",
          response: { id: "resp_1", metadata: { requested_by: "interview_app", after_message: "1" } },
        });
        session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[second].id } });
        session.listeners.transport_event({ type: "response.done" });
        expect(session.requested).toBe(1); // one spoken prompt, nothing owed
        expect(session.sent).toContainEqual({ type: "conversation.item.delete", item_id: items()[second].id });
        expect(session.sent.filter((e) => (e as { type: string }).type === "conversation.item.delete")).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("never sends a superseded app message again: a newer jump confirmed first stands", () => {
    vi.useFakeTimers();
    try {
      const { voice, session, events } = build();
      const items = () =>
        session.sent
          .filter((e) => (e as { type: string }).type === "conversation.item.create")
          .map((e) => (e as { item: { id: string; content: { text: string }[] } }).item);
      const first = vi.fn();
      const second = vi.fn();
      voice.say("[Interview app] question 2", first); // its confirmation is withheld
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS / 2);
      voice.say("[Interview app] question 3", second);
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[1].id } });
      expect(second).toHaveBeenCalledTimes(1);
      const replies = session.requested;
      expect(replies).toBe(1); // the newer one's reply: it covers the older (superseded) one
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS * APP_MESSAGE_TRIES);
      // The older jump isn't sent again, asks for no reply, and doesn't fail the call.
      expect(items().map((i) => i.content[0].text)).toEqual([
        "[Interview app] question 2",
        "[Interview app] question 3",
      ]);
      expect(session.requested).toBe(replies);
      expect(events.error).not.toHaveBeenCalled();
      // Superseded before either is confirmed: only the newer one is sent again.
      voice.say("[Interview app] question 4", vi.fn());
      voice.say("[Interview app] question 5", vi.fn());
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS);
      expect(session.requested).toBe(replies); // none asked for until the server has one
      expect(
        items()
          .map((i) => i.content[0].text)
          .slice(2),
      ).toEqual(["[Interview app] question 4", "[Interview app] question 5", "[Interview app] question 5"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an older jump confirmed after a newer one was sent asks for no reply: only the newer one is answered", () => {
    vi.useFakeTimers();
    try {
      const { voice, session } = build();
      const items = () =>
        session.sent
          .filter((e) => (e as { type: string }).type === "conversation.item.create")
          .map((e) => (e as { item: { id: string } }).item);
      const first = vi.fn();
      const second = vi.fn();
      voice.say("[Interview app] question 2", first, 1);
      voice.say("[Interview app] question 3", second, 2);
      const [older, newer] = items();
      // Confirmed in the order they were sent, after both were sent.
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: older.id } });
      expect(first).toHaveBeenCalledTimes(1);
      expect(session.requests).toEqual([]); // question 2 is already superseded: nobody should read it
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: newer.id } });
      expect(second).toHaveBeenCalledTimes(1);
      expect(session.requests).toEqual([
        { metadata: { requested_by: "interview_app", after_message: "2", app_stamp: "2" } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a superseded app message go once a newer one is confirmed, telling it then; closing lets every one go", () => {
    vi.useFakeTimers();
    try {
      const { voice, session } = build();
      const items = () =>
        session.sent
          .filter((e) => (e as { type: string }).type === "conversation.item.create")
          .map((e) => (e as { item: { id: string } }).item);
      const first = vi.fn();
      const second = vi.fn();
      voice.say("[Interview app] question 2", first); // never confirmed itself
      voice.say("[Interview app] question 3", second);
      vi.advanceTimersByTime(APP_MESSAGE_ACK_MS); // the newer is sent again; the older only waits
      const [older, , resent] = items();
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: resent.id } });
      // The channel is ordered: the server has handled the older one by now.
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: older.id } }); // late
      expect(first).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0); // nothing left waiting

      const unanswered = vi.fn();
      voice.say("[Interview app] question 4", unanswered);
      voice.say("[Interview app] question 5", vi.fn());
      expect(vi.getTimerCount()).toBe(2);
      voice.close();
      expect(vi.getTimerCount()).toBe(0); // closing lets them go
      session.listeners.transport_event({ type: "conversation.item.added", item: { id: items()[3].id } });
      expect(unanswered).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes typed answers, interrupts, mute and close through", () => {
    const { voice, session } = build();
    voice.sendText("3.5", "typed_1_abc");
    voice.interrupt();
    voice.mute(true);
    voice.close();
    expect(session.sent).toEqual([
      {
        type: "conversation.item.create",
        item: { id: "typed_1_abc", type: "message", role: "user", content: [{ type: "input_text", text: "3.5" }] },
      },
    ]);
    expect(session.requested).toBe(1); // and asks for the reply
    expect(session.interrupt).toHaveBeenCalled();
    expect(session.mute).toHaveBeenCalledWith(true);
    expect(session.close).toHaveBeenCalled();
  });

  it.each([
    ["failed", [], true],
    ["cancelled", [], true],
    ["incomplete", [], true],
    ["completed", [], true], // it had nothing to say
    ["completed", [{ type: "message" }], false], // heard soon, if not yet
    ["completed", [{ type: "function_call" }], false], // goes on after the tool's result
  ])("reports a reply that will not be heard: %s with %j", (status, output, unheard) => {
    const { session, events } = build();
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_1" } });
    session.listeners.transport_event({ type: "response.done", response: { id: "resp_1", status, output } });
    expect(events.responseUnheard.mock.calls).toEqual(unheard ? [["resp_1"]] : []);
  });

  it("reports speaking, drafts, history and errors", () => {
    const { session, events } = build();
    // As the server reports what plays over WebRTC: the SDK's own audio events don't.
    session.listeners.transport_event({ type: "output_audio_buffer.started", response_id: "resp_8" });
    expect(events.agentSpeaking).toHaveBeenLastCalledWith(true, false, "resp_8");
    // Written in full, but still playing: neither of these is the end of it.
    session.listeners.transport_event({
      type: "response.done",
      response: { id: "resp_8", status: "completed", output: [{ type: "message" }] },
    });
    session.listeners.audio_stopped?.();
    expect(events.agentSpeaking).toHaveBeenCalledTimes(1);
    session.listeners.transport_event({ type: "output_audio_buffer.cleared", response_id: "resp_8" });
    expect(events.agentSpeaking).toHaveBeenLastCalledWith(false, true); // cut off, not finished
    session.listeners.transport_event({ type: "output_audio_buffer.started", response_id: "resp_9" });
    session.listeners.transport_event({ type: "output_audio_buffer.stopped", response_id: "resp_9" });
    expect(events.agentSpeaking).toHaveBeenLastCalledWith(false);
    expect(events.responseAudioDone).toHaveBeenLastCalledWith("resp_9");

    session.listeners.transport_event({ type: "input_audio_buffer.speech_started" });
    expect(events.candidateSpeaking).toHaveBeenLastCalledWith(true, undefined);
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "u1",
      delta: "Three ",
    });
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "u1",
      delta: "point five",
    });
    // Each turn's draft is reported with its item id, so it stays with its turn.
    expect(events.candidateDraft).toHaveBeenLastCalledWith("u1", "Three point five");
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "u2",
      delta: "And",
    });
    expect(events.candidateDraft).toHaveBeenLastCalledWith("u2", "And");

    const history = [
      {
        itemId: "u1",
        type: "message",
        role: "user",
        status: "completed",
        content: [{ type: "input_audio", transcript: "Three point five." }],
      },
    ];
    session.listeners.history_updated(history);
    expect(events.history).toHaveBeenLastCalledWith(history);

    session.listeners.transport_event({ type: "response.created", response: { id: "resp_1" } });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_1", false, undefined, undefined); // the server's own, to speech
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_2", metadata: { requested_by: "interview_app", after_message: "3" } },
    });
    // One the app asked for, once three app messages had been said.
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_2", true, 3, undefined);
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_3", metadata: { requested_by: "interview_app", after_message: "3", app_stamp: "4" } },
    });
    // With the app's stamp for the request, as it gave it.
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_3", true, 3, 4);

    session.listeners.error({ type: "error", error: new Error("boom") });
    expect(events.error).toHaveBeenLastCalledWith({ message: "boom", fatal: true });
  });

  it("stamps each reply the app asks for, and a reply owed for several requests carries the latest stamp", () => {
    const { voice, session } = build();
    const stamps = () => session.requests.map((r) => (r as { metadata: Record<string, string> }).metadata.app_stamp);
    // The server takes each request: its reply echoes the request's metadata.
    const taken = (id: string) =>
      session.listeners.transport_event({
        type: "response.created",
        response: { id, metadata: (session.requests.at(-1) as { metadata: Record<string, string> }).metadata },
      });
    voice.sendText("A typed answer.", "typed_1", 2);
    expect(stamps()).toEqual(["2"]);
    taken("resp_1");
    // While a reply is under way: one reply is owed, for the latest screen.
    voice.sendText("Another.", "typed_2", 3);
    voice.say("[Interview app] jumped", undefined, 4);
    session.listeners.transport_event({ type: "response.done" });
    expect(stamps()).toEqual(["2", "4"]);
    taken("resp_2");
    session.listeners.transport_event({ type: "response.done" });
    // A request the server refuses (a reply it had begun) is asked for again, with its stamp.
    voice.sendText("A third.", "typed_3", 5);
    session.listeners.error({
      type: "error",
      error: {
        type: "error",
        error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
      },
    });
    session.listeners.transport_event({ type: "response.done" });
    expect(stamps()).toEqual(["2", "4", "5", "5"]);
    // An app message awaiting confirmation is stamped when its reply is asked for.
    voice.say("[Interview app] skipped", vi.fn(), 6);
    expect(stamps()).toHaveLength(4);
    const item = (session.sent.at(-1) as { item: { id: string } }).item;
    session.listeners.transport_event({ type: "conversation.item.added", item: { id: item.id } });
    expect(stamps()).toEqual(["2", "4", "5", "5", "6"]);
  });

  it("a reply owed for a typed answer and a jump, from different screens, is marked mixed; one screen's alone isn't", () => {
    const { voice, session, events } = build();
    const meta = () => (session.requests.at(-1) as { metadata: Record<string, string> }).metadata;
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_busy" } });
    voice.sendText("A typed answer on question 1.", "typed_1", 3);
    voice.sendText("And more, on question 1.", "typed_2", 3);
    session.listeners.transport_event({ type: "response.done" });
    expect(meta().app_stamp).toBe("3");
    expect(meta().app_mixed).toBeUndefined(); // one screen's requests
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_same", metadata: meta() } });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_same", true, 0, 3);
    // Behind it: a typed answer on question 1, then a jump to question 2.
    voice.sendText("Another typed answer.", "typed_3", 3);
    voice.say("[Interview app] jumped to question 2", undefined, 4);
    session.listeners.transport_event({ type: "response.done" });
    expect(meta()).toMatchObject({ app_stamp: "4", app_mixed: "1" });
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_mixed", metadata: meta() } });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_mixed", true, expect.any(Number), 4, true);
  });

  it("two requests sent before the server's reply to speech begins, both refused, are asked again as one mixed reply", () => {
    const { voice, session, events } = build();
    const meta = () => (session.requests.at(-1) as { metadata: Record<string, string> }).metadata;
    const busy = () =>
      session.listeners.error({
        type: "error",
        error: {
          type: "error",
          error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
        },
      });
    // The server has begun a reply to speech; the app hasn't heard yet. A typed
    // answer on question 1, then a jump to question 2: both asked for at once.
    voice.sendText("A typed answer on question 1.", "typed_1", 3);
    voice.say("[Interview app] jumped to question 2", undefined, 4);
    expect(session.requests.map((r) => (r as { metadata: Record<string, string> }).metadata.app_stamp)).toEqual([
      "3",
      "4",
    ]);
    busy(); // the typed answer's request, refused
    busy(); // the jump's, refused
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_speech" } });
    session.listeners.transport_event({ type: "response.done" });
    // Asked again once: for both, so it may answer question 1 and can't move question 2.
    expect(session.requests).toHaveLength(3);
    expect(meta()).toMatchObject({ app_stamp: "4", app_mixed: "1" });
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_again", metadata: meta() } });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_again", true, expect.any(Number), 4, true);
  });

  it("a request the server took isn't the one a later refusal names", () => {
    const { voice, session } = build();
    const meta = () => (session.requests.at(-1) as { metadata: Record<string, string> }).metadata;
    voice.sendText("A typed answer.", "typed_1", 3);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_typed", metadata: meta() } });
    session.listeners.transport_event({ type: "response.done" });
    voice.say("[Interview app] jumped to question 2", undefined, 4);
    session.listeners.error({
      type: "error",
      error: {
        type: "error",
        error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
      },
    });
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_other" } });
    session.listeners.transport_event({ type: "response.done" });
    expect(meta().app_stamp).toBe("4");
    expect(meta().app_mixed).toBeUndefined(); // the jump's alone
  });

  it("a typed answer's queued reply never claims an app message still awaiting its confirmation", () => {
    const { voice, session, events } = build();
    const after = () => session.requests.map((r) => (r as { metadata: Record<string, string> }).metadata.after_message);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_busy" } });
    voice.sendText("A typed answer.", "typed_1"); // its reply waits for the one under way
    const skipped = vi.fn();
    const skip = voice.say("[Interview app] skipped the last question", skipped); // not confirmed yet
    session.listeners.transport_event({ type: "response.done" });
    // The typed answer's reply is asked for now: it answers no app message yet.
    expect(after()).toEqual(["0"]);
    const item = (
      session.sent.find(
        (e) =>
          (e as { type: string }).type === "conversation.item.create" &&
          (e as { item: { role: string } }).item.role === "system",
      ) as { item: { id: string } }
    ).item;
    session.listeners.transport_event({ type: "conversation.item.added", item: { id: item.id } });
    expect(skipped).toHaveBeenCalled();
    // The typed reply starts only after the skip's confirmation: it still reports the earlier message.
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_typed", metadata: (session.requests[0] as { metadata: Record<string, string> }).metadata },
    });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_typed", true, 0, undefined);
    expect(after()).toEqual(["0", String(skip)]); // the skip's own reply is asked for once it is confirmed
  });

  it("tells a fatal error from one a live call shrugs off", () => {
    const { session, events } = build();
    const serverError = (code: string, message = code) => ({
      type: "error",
      error: { type: "error", error: { type: "invalid_request_error", code, message } },
    });
    for (const code of [
      "response_cancel_not_active",
      "conversation_already_has_active_response",
      "input_audio_buffer_commit_empty",
    ]) {
      session.listeners.error(serverError(code));
      expect(events.error).toHaveBeenLastCalledWith({ code, message: code, fatal: false });
    }
    session.listeners.error(serverError("session_expired", "Your session hit the maximum duration."));
    expect(events.error).toHaveBeenLastCalledWith({
      code: "session_expired",
      message: "Your session hit the maximum duration.",
      fatal: true,
    });
    const slip = Object.assign(new Error("Tool nope not found"), { name: "ModelBehaviorError" });
    session.listeners.error({ type: "error", error: slip });
    expect(events.error).toHaveBeenLastCalledWith({ message: "Tool nope not found", fatal: false });
  });

  it("reports a reply that failed as an error, but not one cut short by an interruption", () => {
    const { session, events } = build();
    const done = (response: object) => session.listeners.transport_event({ type: "response.done", response });
    done({ id: "r1", status: "completed" });
    done({ id: "r2", status: "cancelled", status_details: { type: "cancelled", reason: "turn_detected" } });
    done({ id: "r3", status: "incomplete", status_details: { type: "incomplete", reason: "max_output_tokens" } });
    expect(events.error).not.toHaveBeenCalled();
    done({
      id: "r4",
      status: "failed",
      status_details: {
        type: "failed",
        error: { type: "server_error", code: "internal_error", message: "Something broke" },
      },
    });
    expect(events.error).toHaveBeenLastCalledWith({ code: "internal_error", message: "Something broke", fatal: true });
    done({ id: "r5", status: "failed", status_details: { type: "failed" } }); // no details from the server
    expect(events.error).toHaveBeenLastCalledWith({
      code: "response_failed",
      message: "The voice interviewer's reply failed",
      fatal: true,
    });
  });

  it("reports each candidate turn when speech starts, with its item id", () => {
    const { session, events } = build();
    session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u7", audio_start_ms: 10 });
    expect(events.candidateTurn).toHaveBeenCalledWith("u7", 10);
    session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u8" });
    expect(events.candidateTurn).toHaveBeenLastCalledWith("u8", undefined);
    expect(events.candidateSpeaking).toHaveBeenLastCalledWith(true, undefined);
  });

  it("reports the time just before the server's answer is applied, once, whatever the connection's events do", async () => {
    const { events } = build();
    const applied: RTCSessionDescriptionInit[] = [];
    const pc = {
      getSenders: () => [],
      connectionState: "new",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setRemoteDescription: vi.fn(async (d: RTCSessionDescriptionInit) => void applied.push(d)),
    };
    sdk.transports[0].changePeerConnection(pc);
    expect(pc.addEventListener).not.toHaveBeenCalled(); // a state-change event may come any time later
    const now = vi.spyOn(performance, "now").mockReturnValue(1234);
    await pc.setRemoteDescription({ type: "answer", sdp: "v=0" });
    expect(events.answerApplied).toHaveBeenCalledExactlyOnceWith(1234);
    expect(applied).toEqual([{ type: "answer", sdp: "v=0" }]); // still applied
    now.mockReturnValue(5000);
    await pc.setRemoteDescription({ type: "answer", sdp: "v=0" }); // renegotiation proves nothing new
    expect(events.answerApplied).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it("reports where in the call's audio the candidate's speech began and ended", () => {
    const { session, events } = build();
    session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u7", audio_start_ms: 10 });
    expect(events.candidateSpeaking).toHaveBeenLastCalledWith(true, 10);
    session.listeners.transport_event({ type: "input_audio_buffer.speech_stopped", item_id: "u7", audio_end_ms: 900 });
    expect(events.candidateSpeaking).toHaveBeenLastCalledWith(false, 900);
    session.listeners.transport_event({ type: "input_audio_buffer.speech_stopped", item_id: "u8" });
    expect(events.candidateSpeaking).toHaveBeenLastCalledWith(false, undefined);
  });

  it("reports the spoken lines each response adds, not its tool calls", () => {
    const { session, events } = build();
    session.listeners.transport_event({
      type: "response.output_item.added",
      response_id: "resp_1",
      item: { id: "a1", type: "message" },
    });
    session.listeners.transport_event({
      type: "response.output_item.added",
      response_id: "resp_1",
      item: { id: "f1", type: "function_call" },
    });
    expect(events.responseItem).toHaveBeenCalledTimes(1);
    expect(events.responseItem).toHaveBeenCalledWith("resp_1", "a1");
  });

  it("reports a failed transcription and drops its draft", () => {
    const { session, events } = build();
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "u1",
      delta: "Half",
    });
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.failed",
      item_id: "u1",
      error: {},
    });
    expect(events.transcriptFailed).toHaveBeenCalledWith("u1");
    // Its draft starts afresh if the item ever gets more deltas.
    session.listeners.transport_event({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "u1",
      delta: "Again",
    });
    expect(events.candidateDraft).toHaveBeenLastCalledWith("u1", "Again");
  });

  it("endTurn commits the candidate's audio only while they are speaking", () => {
    const { voice, session } = build();
    voice.endTurn();
    expect(session.sent).toEqual([]);

    session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u1" });
    voice.endTurn();
    voice.endTurn();
    expect(session.sent).toEqual([{ type: "input_audio_buffer.commit" }]);

    session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u2" });
    session.listeners.transport_event({ type: "input_audio_buffer.speech_stopped", item_id: "u2" });
    voice.endTurn();
    expect(session.sent).toHaveLength(1);
  });

  it("tags the reply the SDK asks for after a tool's result, and reports it as a continuation", () => {
    const { session, events } = build();
    const { transport } = session as unknown as { transport: { requestResponse: () => void } };
    transport.requestResponse(); // as the SDK does once a tool's result is sent
    expect(session.requests.at(-1)).toEqual({ metadata: { requested_by: "tool_result" } });
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_tool", metadata: { requested_by: "tool_result" } },
    });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_tool", false, undefined, undefined, false, true);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_server", metadata: null } });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_server", false, undefined, undefined);
  });

  it("stamps the SDK's reply after a tool's result with the screen the result left", async () => {
    let screen = 4;
    const events = { responseStarted: vi.fn() };
    realtimeVoiceSession(
      VOICE_SETUP,
      {
        nextQuestion: vi.fn(async () => {
          screen += 1; // the tool moved the screen on
          return "next";
        }),
        endInterview: vi.fn(async () => "ended"),
        explainingAnswer: vi.fn(async () => "recorded"),
        showPoint: vi.fn(async () => "shown"),
        goToQuestion: vi.fn(async () => "gone"),
        stamp: () => screen,
      },
      events,
    );
    const session = sdk.sessions.at(-1)!;
    const tool = sdk.agents.at(-1)!.tools.find((t) => t.name === "next_question")!;
    await tool.execute({ reason: "answered", only_asked: false }, undefined, {
      toolCall: { responseId: "resp_asked" },
    });
    screen = 6; // a jump, acknowledged before the continuation begins
    const { transport } = session as unknown as { transport: { requestResponse: () => void } };
    transport.requestResponse(); // as the SDK does once the tool's result is sent
    const request = session.requests.at(-1) as { metadata: Record<string, string> };
    expect(request).toEqual({ metadata: { requested_by: "tool_result", app_stamp: "5" } });
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_cont", metadata: request.metadata },
    });
    expect(events.responseStarted).toHaveBeenLastCalledWith("resp_cont", false, undefined, 5, false, true);
  });

  it("a refused continuation shifts no queued app request and leaves no reply owed", () => {
    const { voice, session } = build();
    const { transport } = session as unknown as { transport: { requestResponse: () => void } };
    const busy = () =>
      session.listeners.error({
        type: "error",
        error: {
          type: "error",
          error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
        },
      });
    // On its own: refused while the server's reply to speech is under way.
    transport.requestResponse();
    busy();
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_speech" } });
    session.listeners.transport_event({ type: "response.done" });
    expect(session.requests).toHaveLength(1); // nothing asked for again

    // With a typed answer's request queued behind it: the refusal is the continuation's.
    transport.requestResponse();
    voice.sendText("A typed answer.", "typed_1", 3);
    busy();
    const typed = session.requests.at(-1) as { metadata: Record<string, string> };
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_typed", metadata: typed.metadata },
    });
    session.listeners.transport_event({ type: "response.done" });
    // The typed answer's request was taken: none is owed, and a later refusal is nobody's.
    expect(session.requests).toHaveLength(3);
    voice.say("[Interview app] jumped", undefined, 4);
    busy(); // the jump's request: asked for again once the reply under way is done
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_other" } });
    session.listeners.transport_event({ type: "response.done" });
    const again = session.requests.at(-1) as { metadata: Record<string, string> };
    expect(session.requests).toHaveLength(5);
    expect(again.metadata.app_stamp).toBe("4");
    expect(again.metadata.app_mixed).toBeUndefined();
  });

  it("a typed answer's request refused after the continuation's is asked for again, once, with its own stamp", () => {
    const { voice, session } = build();
    const { transport } = session as unknown as { transport: { requestResponse: () => void } };
    const busy = () =>
      session.listeners.error({
        type: "error",
        error: {
          type: "error",
          error: { type: "invalid_request_error", code: "conversation_already_has_active_response", message: "busy" },
        },
      });
    transport.requestResponse();
    voice.sendText("A typed answer.", "typed_1", 3);
    session.listeners.transport_event({ type: "response.created", response: { id: "resp_speech" } });
    busy(); // the continuation's
    busy(); // the typed answer's
    expect(session.requests).toHaveLength(2);
    session.listeners.transport_event({ type: "response.done" });
    expect(session.requests).toHaveLength(3);
    const again = session.requests.at(-1) as { metadata: Record<string, string> };
    expect(again.metadata.app_stamp).toBe("3");
    session.listeners.transport_event({
      type: "response.created",
      response: { id: "resp_typed", metadata: again.metadata },
    });
    session.listeners.transport_event({ type: "response.done" });
    expect(session.requests).toHaveLength(3);
  });

  it("endTurn sends its commit again, a bounded number of times, while the server refuses it as empty", () => {
    vi.useFakeTimers();
    try {
      const { voice, session } = build();
      const commit = { type: "input_audio_buffer.commit" };
      const empty = {
        type: "error",
        error: {
          type: "error",
          error: {
            type: "invalid_request_error",
            code: "input_audio_buffer_commit_empty",
            message: "buffer too small",
          },
        },
      };
      session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u1" });
      voice.endTurn();
      session.listeners.error(empty); // the turn had only just begun
      vi.advanceTimersByTime(COMMIT_RETRY_MS);
      expect(session.sent).toEqual([commit, commit]); // sent again
      session.listeners.transport_event({ type: "input_audio_buffer.committed", item_id: "u1" });
      session.listeners.error(empty); // a late refusal of an older commit: the turn is committed
      vi.advanceTimersByTime(COMMIT_RETRY_MS * 4);
      expect(session.sent).toEqual([commit, commit]);

      // Refused every time: given up after its retries.
      session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u2" });
      voice.endTurn();
      for (let i = 0; i < COMMIT_RETRIES + 2; i++) {
        session.listeners.error(empty);
        vi.advanceTimersByTime(COMMIT_RETRY_MS);
      }
      expect(session.sent).toHaveLength(2 + 1 + COMMIT_RETRIES);

      // Not retried once the call is closed.
      session.listeners.transport_event({ type: "input_audio_buffer.speech_started", item_id: "u3" });
      voice.endTurn();
      session.listeners.error(empty);
      voice.close();
      vi.advanceTimersByTime(COMMIT_RETRY_MS * 4);
      expect(session.sent).toHaveLength(2 + 1 + COMMIT_RETRIES + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails the connect when the connection drops before it is up, though the SDK's connect never settles", async () => {
    const { voice, session, events } = build();
    session.connect.mockImplementation(() => new Promise(() => {})); // never settles
    const connecting = voice.connect();
    session.transportListeners.connection_change("disconnected"); // speech may already have flowed
    await expect(connecting).rejects.toMatchObject({ name: "NetworkError" });
    expect(events.disconnected).not.toHaveBeenCalled(); // the failed connect reports it, once
  });

  it("fails the connect when the connection drops before the SDK's connect resolves", async () => {
    const { voice, session } = build();
    let open!: () => void;
    session.connect.mockImplementation(() => new Promise<void>((r) => (open = r)));
    const connecting = voice.connect();
    session.transportListeners.connection_change("disconnected");
    open(); // resolves afterwards: the connection still isn't live
    await expect(connecting).rejects.toMatchObject({ name: "NetworkError" });
  });

  it("fails the connect when the connection drops after the SDK's connect settled, before the connect finished", async () => {
    const { voice, session, events } = build();
    let open!: () => void;
    session.connect.mockImplementation(() => new Promise<void>((r) => (open = r)));
    const connecting = voice.connect();
    open(); // the SDK's connect has settled...
    session.transportListeners.connection_change("disconnected"); // ...and the connection drops before the wrapper resumes
    await expect(connecting).rejects.toMatchObject({ name: "NetworkError" });
    expect(events.disconnected).not.toHaveBeenCalled(); // the failed connect reports it, once
  });

  it("reports a dropped connection, but not one it closed itself", async () => {
    const { voice, session, events } = build();
    await voice.connect();
    session.transportListeners.connection_change("disconnected");
    expect(events.disconnected).toHaveBeenCalledTimes(1);
    voice.close();
    session.transportListeners.connection_change("disconnected");
    expect(events.disconnected).toHaveBeenCalledTimes(1);
  });
});

describe("voiceCallSupported", () => {
  it("needs WebRTC and microphone capture", () => {
    expect(voiceCallSupported()).toBe(false); // jsdom has neither
    vi.stubGlobal("RTCPeerConnection", function RTCPeerConnection() {});
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => ({}) }, configurable: true });
    try {
      expect(voiceCallSupported()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
    }
  });
});
