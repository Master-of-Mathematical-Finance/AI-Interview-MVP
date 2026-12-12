import { OpenAIRealtimeWebSocket } from "@openai/agents/realtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VOICE_SETUP } from "@/test/fake-interview";

import { createRealtimeVoiceSession, type VoiceSession } from "./realtime-session";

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
  voice = factory(VOICE_SETUP, { nextQuestion: vi.fn(async () => "next"), endInterview: vi.fn(async () => "ended") }, {});
  await voice.connect();
  await vi.waitFor(() => expect(sockets[0]?.sent.some((e) => e.type === "session.update")).toBe(true));
  return sockets[0];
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
    const session = updates.at(-1)!.session as Record<string, unknown>;

    // Everything the server chose survives the SDK's defaults.
    expect(session).toMatchObject(VOICE_SETUP.session);
    // And the two interview tools are declared.
    const tools = session.tools as { type: string; name: string }[];
    expect(tools.map((t) => t.name).sort()).toEqual(["end_interview", "next_question"]);
    expect(tools.every((t) => t.type === "function")).toBe(true);
  });

  it("every session.update it sends keeps the server's voice, instructions and turn detection", async () => {
    const socket = await connectedSession();
    for (const update of socket.sent.filter((e) => e.type === "session.update")) {
      const session = update.session as typeof VOICE_SETUP.session;
      if (session.instructions !== undefined) expect(session.instructions).toBe(VOICE_SETUP.session.instructions);
      if (session.audio?.output?.voice !== undefined) expect(session.audio.output.voice).toBe("marin");
      if (session.audio?.input?.turn_detection !== undefined) {
        expect(session.audio.input.turn_detection).toEqual(VOICE_SETUP.session.audio?.input?.turn_detection);
      }
    }
  });
});
