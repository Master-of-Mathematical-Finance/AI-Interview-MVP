import { OpenAIRealtimeWebSocket } from "@openai/agents/realtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VOICE_SETUP } from "@/test/fake-interview";

import { createRealtimeVoiceSession, realtimeVoiceSession, type VoiceSession } from "./realtime-session";
import {
  END_INTERVIEW_TOOL,
  EXPLAINING_ANSWER_TOOL,
  GO_TO_QUESTION_TOOL,
  NEXT_QUESTION_TOOL,
  ONLY_ASKED,
  SHOW_POINT_TOOL,
} from "./voice-agent";

/**
 * The pinned Agents SDK, unmocked: our session over the SDK's WebSocket transport
 * with a fake socket, to see the `session.update` it really sends. The WebRTC
 * transport the browser uses sends the same update (both apply the session's
 * config through the shared transport base).
 */
class FakeSocket extends EventTarget {
  readyState = 0;
  sent: { type: string; [key: string]: unknown }[] = [];

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
}

type SdkSocket = Awaited<
  ReturnType<NonNullable<NonNullable<ConstructorParameters<typeof OpenAIRealtimeWebSocket>[0]>["createWebSocket"]>>
>;

const sockets: FakeSocket[] = [];
const tokens: string[] = [];
let voice: VoiceSession | null = null;

async function connectedSession() {
  const factory = createRealtimeVoiceSession(
    () =>
      new OpenAIRealtimeWebSocket({
        // As over WebRTC, the bearer is the student's own token, not an OpenAI key.
        useInsecureApiKey: true,
        createWebSocket: async ({ apiKey }) => {
          tokens.push(apiKey);
          const socket = new FakeSocket();
          sockets.push(socket);
          setTimeout(() => socket.open(), 0);
          return socket as unknown as SdkSocket;
        },
      }),
  );
  voice = factory(
    VOICE_SETUP,
    {
      nextQuestion: vi.fn(async () => "next"),
      endInterview: vi.fn(async () => "ended"),
      explainingAnswer: vi.fn(),
      showPoint: vi.fn(),
      goToQuestion: vi.fn(),
    },
    {},
  );
  await voice.connect();
  await vi.waitFor(() => expect(sockets[0]?.sent.some((e) => e.type === "session.update")).toBe(true));
  return sockets[0];
}

/**
 * The session.update the SDK must send: the server's config, plus only what the
 * SDK adds (audio formats, the default speed, and the interview tools).
 */
function expectedSession() {
  const only_asked = { type: "boolean", description: ONLY_ASKED };
  const server = VOICE_SETUP.session;
  const pcm = { type: "audio/pcm", rate: 24000 };
  return {
    ...server,
    audio: {
      input: { ...server.audio?.input, format: pcm },
      output: { ...server.audio?.output, format: pcm, speed: 1 },
    },
    tools: [
      {
        type: "function",
        name: NEXT_QUESTION_TOOL.name,
        description: NEXT_QUESTION_TOOL.description,
        parameters: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: { reason: { type: "string", enum: ["answered", "skipped"] }, only_asked },
          required: ["reason", "only_asked"],
          additionalProperties: false,
        },
      },
      ...[END_INTERVIEW_TOOL, EXPLAINING_ANSWER_TOOL].map(({ name, description }) => ({
        type: "function",
        name,
        description,
        parameters: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
        },
      })),
      {
        type: "function",
        name: SHOW_POINT_TOOL.name,
        description: SHOW_POINT_TOOL.description,
        parameters: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: {
            kind: { type: "string", enum: ["hint", "point"] },
            text: { type: "string" },
            code: { type: ["string", "null"] },
            language: { type: ["string", "null"] },
          },
          required: ["kind", "text", "code", "language"],
          additionalProperties: false,
        },
      },
      {
        type: "function",
        name: GO_TO_QUESTION_TOOL.name,
        description: GO_TO_QUESTION_TOOL.description,
        parameters: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: {
            number: { type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
            only_asked,
          },
          required: ["number", "only_asked"],
          additionalProperties: false,
        },
      },
    ],
  };
}

describe("the session the SDK opens", () => {
  afterEach(() => {
    voice?.close();
    voice = null;
    sockets.length = 0;
    tokens.length = 0;
  });

  it("connects with the token the setup hands out, fetched when the call starts", async () => {
    await connectedSession();
    expect(tokens).toEqual(["jwt-test"]);
  });

  it("sends exactly the config the server opens the call with in its session.update", async () => {
    const socket = await connectedSession();
    const updates = socket.sent.filter((e) => e.type === "session.update");
    expect(updates).toHaveLength(1);

    expect(updates[0].session).toEqual(expectedSession());
  });

  it("never sends the config again: a whole call (messages, interrupting, a tool call) sends one session.update", async () => {
    const socket = await connectedSession();
    const call = voice!;
    const fromServer = (event: Record<string, unknown>) =>
      socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
    call.say("[Interview app] The candidate moved to question 2.", () => {});
    call.interrupt();
    call.endTurn();
    const toolCall = {
      id: "fc1",
      type: "function_call",
      name: NEXT_QUESTION_TOOL.name,
      call_id: "c1",
      arguments: '{"reason":"answered","only_asked":false}',
      status: "completed",
    };
    fromServer({
      type: "response.output_item.done",
      event_id: "e1",
      response_id: "r1",
      output_index: 0,
      item: toolCall,
    });
    fromServer({
      type: "response.done",
      event_id: "e2",
      response: { id: "r1", status: "completed", output: [toolCall] },
    });
    // The tool ran and its output went back: the whole path a call takes was exercised.
    await vi.waitFor(() =>
      expect(socket.sent).toContainEqual(
        expect.objectContaining({
          type: "conversation.item.create",
          item: expect.objectContaining({ type: "function_call_output", call_id: "c1", output: "next" }),
        }),
      ),
    );
    const updates = socket.sent.filter((e) => e.type === "session.update");
    expect(updates).toHaveLength(1); // the one checked above, exactly as the server configured it
    const session = updates[0].session as typeof VOICE_SETUP.session;
    expect(session.instructions).toBe(VOICE_SETUP.session.instructions);
    expect(session.audio?.output?.voice).toBe("marin");
    expect(session.audio?.input?.turn_detection).toEqual(VOICE_SETUP.session.audio?.input?.turn_detection);
  });
});

/**
 * The transport the browser really uses: the pinned SDK's WebRTC one, with a
 * fake peer connection, microphone and network, to see where the offer goes.
 */
describe("the WebRTC call the browser opens", () => {
  class FakeChannel extends EventTarget {
    readyState = "connecting";
    sent: { type: string; [key: string]: unknown }[] = [];
    send(data: string) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = "closed";
    }
    open() {
      this.readyState = "open";
      this.dispatchEvent(new Event("open"));
    }
    receive(event: object) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
    }
  }

  class FakePeerConnection {
    static last: FakePeerConnection | null = null;
    channel = new FakeChannel();
    tracks: unknown[] = [];
    remote: RTCSessionDescriptionInit | null = null;
    ontrack: unknown = null;
    onconnectionstatechange: unknown = null;
    connectionState = "new";
    constructor() {
      FakePeerConnection.last = this;
    }
    createDataChannel() {
      return this.channel;
    }
    addTrack(track: unknown) {
      this.tracks.push(track);
    }
    getSenders() {
      return this.tracks.map((track) => ({ track }));
    }
    listeners: (() => void)[] = [];
    addEventListener(_type: string, listener: () => void) {
      this.listeners.push(listener);
    }
    removeEventListener(_type: string, listener: () => void) {
      this.listeners = this.listeners.filter((l) => l !== listener);
    }
    async createOffer() {
      return { type: "offer", sdp: "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n(the browser's offer)" };
    }
    async setLocalDescription() {}
    async setRemoteDescription(answer: RTCSessionDescriptionInit) {
      this.remote = answer;
      setTimeout(() => this.channel.open(), 0);
    }
    close() {}
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    FakePeerConnection.last = null;
  });

  it("posts the offer to our API's call URL with the student's token, never to OpenAI, and applies our answer", async () => {
    const track = { kind: "audio", enabled: true, stop: vi.fn() };
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response("v=0\r\n(the answer)", {
          status: 201,
          headers: { "Content-Type": "application/sdp", Location: "/v1/realtime/calls/rtc_1" },
        }),
    );
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track] })) },
    });

    const nextQuestion = vi.fn(async () => "next");
    // However the API's address is written (the SDK normalises it).
    const setup = { ...VOICE_SETUP, callUrl: VOICE_SETUP.callUrl.replace("api.test", "API.test:80") };
    const voice = realtimeVoiceSession(
      setup,
      {
        nextQuestion,
        endInterview: vi.fn(async () => "ended"),
        explainingAnswer: vi.fn(),
        showPoint: vi.fn(),
        goToQuestion: vi.fn(),
      },
      {},
    );
    const connecting = voice.connect();
    await vi.waitFor(() => expect(FakePeerConnection.last?.channel.sent.length).toBeGreaterThan(0));
    await globalThis.fetch("http://api.test/other", { headers: { Accept: "text/plain" } }); // meanwhile
    expect(fetch.mock.lastCall).toEqual(["http://api.test/other", { headers: { Accept: "text/plain" } }]);
    fetch.mock.calls.pop();
    const peer = FakePeerConnection.last!;
    peer.channel.receive({ type: "session.updated", event_id: "e1", session: { type: "realtime" } });
    await connecting;

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe(VOICE_SETUP.callUrl);
    expect(String(url)).not.toContain("openai.com");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe("v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n(the browser's offer)");
    expect(init?.headers).toMatchObject({
      "Content-Type": "application/sdp",
      Authorization: "Bearer jwt-test",
      "X-OpenAI-Key": "sk-student",
    });
    // The key goes with the offer only, and `fetch` is left as it was.
    expect(globalThis.fetch).toBe(fetch);
    expect(peer.remote).toEqual({ type: "answer", sdp: "v=0\r\n(the answer)" });
    expect(peer.tracks).toEqual([track]);
    // Over the data channel, exactly the config the server opens the call with, once.
    const updates = () => peer.channel.sent.filter((e) => e.type === "session.update");
    expect(updates()).toHaveLength(1);
    expect(updates()[0].session).toEqual(expectedSession());

    // A whole call's worth of traffic, a tool call included, never sends it again.
    voice.say("[Interview app] The candidate moved to question 2.", () => {});
    const toolCall = {
      id: "fc1",
      type: "function_call",
      name: NEXT_QUESTION_TOOL.name,
      call_id: "c1",
      arguments: '{"reason":"answered","only_asked":false}',
      status: "completed",
    };
    peer.channel.receive({
      type: "response.output_item.done",
      event_id: "e2",
      response_id: "r1",
      output_index: 0,
      item: toolCall,
    });
    peer.channel.receive({
      type: "response.done",
      event_id: "e3",
      response: { id: "r1", status: "completed", output: [toolCall] },
    });
    await vi.waitFor(() =>
      expect(peer.channel.sent).toContainEqual(
        expect.objectContaining({
          type: "conversation.item.create",
          item: expect.objectContaining({ type: "function_call_output", call_id: "c1", output: "next" }),
        }),
      ),
    );
    // The SDK's own request for the reply after the tool's result is tagged as a continuation.
    expect(peer.channel.sent).toContainEqual({
      type: "response.create",
      response: { metadata: { requested_by: "tool_result" } },
      event_id: expect.any(String),
    });
    // The tool learns which response called it, from the SDK itself: stale calls are told apart by it.
    expect(nextQuestion).toHaveBeenCalledTimes(1);
    expect(nextQuestion).toHaveBeenCalledWith("answered", { responseId: "r1", onlyAsked: false });
    expect(updates()).toHaveLength(1);
    voice.close();
  });

  it("adds each key only while its own call connects, however two of them overlap", async () => {
    const refuse: (() => void)[] = [];
    const getUserMedia = vi.fn(() => new Promise<never>((_, reject) => refuse.push(() => reject(new Error("no")))));
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response());
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
    const call = (id: string) => {
      const setup = { ...VOICE_SETUP, callUrl: `http://api.test/${id}`, headers: () => ({ "X-OpenAI-Key": id }) };
      return realtimeVoiceSession(
        setup,
        {
          nextQuestion: vi.fn(),
          endInterview: vi.fn(),
          explainingAnswer: vi.fn(),
          showPoint: vi.fn(),
          goToQuestion: vi.fn(),
        },
        {},
      ).connect();
    };
    const keysSent = async () => {
      fetch.mockClear();
      await Promise.all(["a", "b"].map((id) => globalThis.fetch(`http://api.test/${id}`, { method: "POST" })));
      return fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("X-OpenAI-Key"));
    };
    const a = call("a").catch(() => "refused");
    await vi.waitFor(() => expect(refuse).toHaveLength(1));
    const b = call("b").catch(() => "refused");
    await vi.waitFor(() => expect(refuse).toHaveLength(2));
    expect(await keysSent()).toEqual(["a", "b"]);
    await globalThis.fetch("http://api.test/a"); // not the offer
    expect(fetch.mock.lastCall).toEqual(["http://api.test/a", undefined]);
    refuse[0](); // in the order they started
    expect(await a).toBe("refused");
    await vi.waitFor(async () => expect(await keysSent()).toEqual([null, "b"]));
    refuse[1]();
    expect(await b).toBe("refused");
    await vi.waitFor(() => expect(globalThis.fetch).toBe(fetch));
  });

  it.each([
    [
      "our API refuses fails with its status",
      async () => new Response('{"detail":"OpenAI didn\'t accept this API key"}', { status: 424 }),
      { name: "ApiError", status: 424 },
    ],
    [
      "that can't be sent fails as that",
      async () => Promise.reject(new TypeError("Failed to fetch")),
      { name: "TypeError" },
    ],
  ])("an offer %s", async (_, answer, failure) => {
    const track = { kind: "audio", enabled: true, stop: vi.fn() };
    const refuse = vi.fn(answer);
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.stubGlobal("fetch", refuse);
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track] })) },
    });
    const error = vi.fn();
    const voice = realtimeVoiceSession(
      VOICE_SETUP,
      {
        nextQuestion: vi.fn(),
        endInterview: vi.fn(),
        explainingAnswer: vi.fn(),
        showPoint: vi.fn(),
        goToQuestion: vi.fn(),
      },
      { error },
    );
    await expect(voice.connect()).rejects.toMatchObject(failure);
    expect(error).not.toHaveBeenCalled(); // it would end the call before the reason is known
    expect(globalThis.fetch).toBe(refuse); // left as it was
  });

  it("a microphone the browser refuses fails as that, not as a dropped connection", async () => {
    const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
    vi.stubGlobal("navigator", {
      ...navigator,
      mediaDevices: { getUserMedia: vi.fn(async () => Promise.reject(denied)) },
    });
    const error = vi.fn();
    const voice = realtimeVoiceSession(
      VOICE_SETUP,
      {
        nextQuestion: vi.fn(),
        endInterview: vi.fn(),
        explainingAnswer: vi.fn(),
        showPoint: vi.fn(),
        goToQuestion: vi.fn(),
      },
      { error },
    );
    await expect(voice.connect()).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(error).not.toHaveBeenCalled();
  });

  it.each(["during the microphone prompt", "before the microphone is asked for"] as const)(
    "a call closed %s never sends an offer, and stops a microphone granted after",
    async (when) => {
      const track = { kind: "audio", enabled: true, stop: vi.fn() };
      let grant!: () => void;
      const getUserMedia = vi.fn(
        () =>
          new Promise<{ getAudioTracks: () => (typeof track)[] }>((resolve) => {
            grant = () => resolve({ getAudioTracks: () => [track] });
          }),
      );
      const fetch = vi.fn<typeof globalThis.fetch>();
      const createOffer = vi.spyOn(FakePeerConnection.prototype, "createOffer");
      vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
      vi.stubGlobal("fetch", fetch);
      vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });

      const voice = realtimeVoiceSession(
        VOICE_SETUP,
        {
          nextQuestion: vi.fn(),
          endInterview: vi.fn(),
          explainingAnswer: vi.fn(),
          showPoint: vi.fn(),
          goToQuestion: vi.fn(),
        },
        {},
      );
      const connecting = voice.connect().then(
        () => "settled",
        () => "settled",
      );
      if (when === "during the microphone prompt") {
        await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalled()); // the browser is asking
        voice.close(); // End, or the read-aloud fallback
        grant(); // the candidate allows the microphone afterwards
      } else {
        voice.close(); // before the SDK has got as far as the microphone
      }
      expect(await connecting).toBe("settled"); // the caller isn't left waiting
      await new Promise((r) => setTimeout(r, 20));
      expect(createOffer).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled(); // no call is opened on our server
      if (when === "during the microphone prompt")
        expect(track.stop).toHaveBeenCalled(); // the mic light goes off
      else expect(getUserMedia).not.toHaveBeenCalled();
      createOffer.mockRestore();
    },
  );
});
