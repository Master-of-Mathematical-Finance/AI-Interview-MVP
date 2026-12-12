import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import { MicrophoneError } from "@/lib/interview/microphone";
import type { HistoryItem } from "@/lib/interview/turns";
import type { ConnectVoice, VoiceHandlers } from "@/lib/interview/voice";

import { InterviewRoom } from "./interview-room";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const SECRET = {
  client_secret: "ek_test",
  expires_at: 1_900_000_000,
  model: "gpt-realtime-2.1",
  instructions: "You are a quant interviewer.",
  voice: "marin",
};

const say = (id: string, role: "user" | "assistant", text: string | null, status = "completed"): HistoryItem => ({
  itemId: id,
  type: "message",
  role,
  status,
  content: [{ type: role === "user" ? "input_audio" : "output_audio", transcript: text }],
});

function setup({
  api: routes = {},
  connectError,
  microphoneError,
}: {
  api?: Record<string, unknown>;
  connectError?: unknown;
  microphoneError?: unknown;
} = {}) {
  const calls: { path: string; body?: unknown }[] = [];
  const responses: Record<string, unknown> = {
    "/api/v1/sessions/s-1/realtime-secret": SECRET,
    "/api/v1/sessions/s-1/turns": { count: 1 },
    "/api/v1/sessions/s-1/complete": { overall_score: 7 },
    ...routes,
  };
  const api = vi.fn(async (path: string, init?: { body?: string }) => {
    calls.push({ path, body: init?.body ? JSON.parse(init.body) : undefined });
    const entry = responses[path];
    const value = typeof entry === "function" ? entry() : entry;
    if (value instanceof Error) throw value;
    return value;
  }) as never as ApiCall;

  const track = { stop: vi.fn() };
  const microphone = { getTracks: () => [track] } as unknown as MediaStream;
  const requestMicrophone = vi.fn(async () => {
    if (microphoneError) throw microphoneError;
    return microphone;
  });

  const voice = { mute: vi.fn(), close: vi.fn() };
  let handlers: VoiceHandlers | undefined;
  const connectVoice = vi.fn<ConnectVoice>(async (_config, h) => {
    if (connectError) throw connectError;
    handlers = h;
    return voice;
  });

  render(
    <InterviewRoom sessionId="s-1" api={api} connectVoice={connectVoice} requestMicrophone={requestMicrophone} />,
  );
  const user = userEvent.setup();
  return {
    user,
    calls,
    voice,
    track,
    connectVoice,
    emit: (items: HistoryItem[]) => act(() => handlers!.onHistory(items)),
    speaking: (on: boolean) => act(() => handlers!.onInterviewerSpeaking(on)),
    fail: (error: unknown) => act(() => handlers!.onError(error)),
    turnBodies: () => calls.filter((c) => c.path.endsWith("/turns")).map((c) => c.body),
  };
}

beforeEach(() => push.mockReset());

describe("InterviewRoom", () => {
  it("connects with the backend's secret, instructions and voice", async () => {
    const { user, connectVoice, calls } = setup();
    expect(screen.getByRole("status")).toHaveTextContent("Not connected");

    await user.click(screen.getByRole("button", { name: "Start interview" }));

    expect(await screen.findByRole("button", { name: "End interview" })).toBeInTheDocument();
    expect(calls[0].path).toBe("/api/v1/sessions/s-1/realtime-secret");
    expect(connectVoice).toHaveBeenCalledWith(
      expect.objectContaining({
        clientSecret: "ek_test",
        model: "gpt-realtime-2.1",
        instructions: "You are a quant interviewer.",
        voice: "marin",
      }),
      expect.anything(),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Listening");
  });

  it("shows who is speaking and a live transcript", async () => {
    const { user, emit, speaking } = setup();
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });

    speaking(true);
    expect(screen.getByRole("status")).toHaveTextContent("Interviewer speaking");
    emit([say("a", "assistant", "What is 2 + 2?", "in_progress")]);
    expect(screen.getByText("What is 2 + 2?")).toBeInTheDocument();
    speaking(false);
    emit([say("a", "assistant", "What is 2 + 2?"), say("b", "user", "Four.")]);
    expect(screen.getByText("Four.")).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Listening");
  });

  it("saves each finished turn once, in order", async () => {
    const { user, emit, turnBodies } = setup();
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });

    emit([say("a", "assistant", "Q1?"), say("b", "user", null)]);
    await waitFor(() => expect(turnBodies()).toHaveLength(1));
    // The next reply finishes before the candidate's transcript arrives: it waits.
    emit([say("a", "assistant", "Q1?"), say("b", "user", null), say("c", "assistant", "Q2?")]);
    emit([say("a", "assistant", "Q1?"), say("b", "user", "A1"), say("c", "assistant", "Q2?")]);

    await waitFor(() =>
      expect(turnBodies()).toEqual([
        { turns: [{ speaker: "interviewer", content: "Q1?" }] },
        {
          turns: [
            { speaker: "candidate", content: "A1" },
            { speaker: "interviewer", content: "Q2?" },
          ],
        },
      ]),
    );
  });

  it("mutes and unmutes the microphone", async () => {
    const { user, voice } = setup();
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await user.click(await screen.findByRole("button", { name: "Mute" }));
    expect(voice.mute).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Unmute" }));
    expect(voice.mute).toHaveBeenLastCalledWith(false);
  });

  it("ending saves the rest, completes the session and opens feedback", async () => {
    const { user, emit, voice, calls } = setup();
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });
    emit([say("a", "assistant", "Q1?"), say("b", "user", "Partial answer", "in_progress")]);

    await user.click(screen.getByRole("button", { name: "End interview" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/feedback/s-1"));
    expect(voice.close).toHaveBeenCalled();
    const paths = calls.map((c) => c.path);
    expect(paths.at(-1)).toBe("/api/v1/sessions/s-1/complete");
    expect(calls.at(-2)?.body).toEqual({ turns: [{ speaker: "candidate", content: "Partial answer" }] });
  });

  it("still opens feedback when scoring fails, so it can be retried there", async () => {
    const { user, emit } = setup({ api: { "/api/v1/sessions/s-1/complete": new ApiError(502, "x") } });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });
    emit([say("b", "user", "Answer")]);
    await user.click(screen.getByRole("button", { name: "End interview" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/feedback/s-1"));
  });

  it("explains when there is nothing to score", async () => {
    const { user } = setup({ api: { "/api/v1/sessions/s-1/complete": new ApiError(422, "x") } });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await user.click(await screen.findByRole("button", { name: "End interview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("nothing to score");
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Back to practice" })).toHaveAttribute("href", "/interview");
  });

  it("lets the student retry ending when the last answers can't be saved", async () => {
    let failSave = true;
    const { user, emit } = setup({
      api: {
        "/api/v1/sessions/s-1/turns": () => (failSave ? new ApiError(500, "x") : { count: 1 }),
      },
    });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });
    emit([say("b", "user", "Answer")]);
    expect(await screen.findByRole("alert")).toHaveTextContent("haven't been saved yet");

    await user.click(screen.getByRole("button", { name: "End interview" }));
    expect(await screen.findByText(/couldn't save your last answers/)).toBeInTheDocument();
    failSave = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/feedback/s-1"));
  });

  it("explains a blocked microphone and lets the student try again", async () => {
    const { user, connectVoice, calls } = setup({ microphoneError: new MicrophoneError("denied") });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Allow microphone access");
    expect(connectVoice).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("explains a connection failure, releases the microphone and offers a retry", async () => {
    const { user, track } = setup({ connectError: new Error("ICE failed") });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't connect to the interviewer");
    expect(track.stop).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("explains when voice interviews aren't configured", async () => {
    const { user } = setup({ api: { "/api/v1/sessions/s-1/realtime-secret": new ApiError(503, "x") } });
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("aren't switched on");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("warns about errors during the interview without ending it", async () => {
    const { user, fail } = setup();
    await user.click(screen.getByRole("button", { name: "Start interview" }));
    await screen.findByRole("button", { name: "End interview" });
    fail(new Error("data channel closed"));
    expect(screen.getByRole("alert")).toHaveTextContent("your answers so far are kept");
    expect(screen.getByRole("button", { name: "End interview" })).toBeInTheDocument();
  });
});
