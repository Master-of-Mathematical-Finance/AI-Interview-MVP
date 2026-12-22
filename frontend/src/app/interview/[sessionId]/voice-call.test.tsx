import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Activity } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import type { SaveOptions, TurnIn } from "@/lib/interview/api";
import type { ToolCall } from "@/lib/interview/realtime-session";
import { CALL_QUESTIONS, FEEDBACK, VOICE_SETUP, fakeInterviewApi, fakeSpeaker } from "@/test/fake-interview";
import { answersFromTurns, appMessages, askedText, toolResults } from "@/lib/interview/voice-agent";
import { clearOpenAIKey, saveOpenAIKey } from "@/lib/openai-key";
import { FakeVoice } from "@/test/fake-voice";

import { InterviewCall } from "./interview-call";
import { explanationBatchId, SAVE_TIMEOUT_MS, endTiming } from "./voice-call";

/** A saved turn, with the attempt it belongs to. */
const turn = (speaker: TurnIn["speaker"], content: string, question_id: string) =>
  expect.objectContaining({ speaker, content, question_id, attempt_id: expect.any(String) });

// End's wait for speech still on its way is only exercised where a test says so.
const END_GRACE_MS = endTiming.graceMs;
beforeEach(() => {
  endTiming.graceMs = 0;
});
afterEach(() => {
  endTiming.graceMs = END_GRACE_MS;
});

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

async function renderVoiceCall({ api = fakeInterviewApi(), voice = new FakeVoice(), speaker = fakeSpeaker() } = {}) {
  // Next.js keeps a route's state while it is hidden (Activity) and shows it again on return.
  const ui = (mode: "visible" | "hidden") => (
    <ToastProvider>
      <Activity mode={mode}>
        <InterviewCall
          sessionId="s1"
          voice="cedar"
          api={api}
          speaker={speaker}
          recognition={null}
          voiceSession={voice.factory}
        />
      </Activity>
    </ToastProvider>
  );
  const { unmount, rerender } = render(ui("visible"));
  await screen.findByRole("region", { name: "Mock interview" });
  const hide = () => rerender(ui("hidden"));
  const show = () => rerender(ui("visible"));
  return { api, voice, speaker, unmount, hide, show };
}

/** Connected: the app has told the agent the candidate is ready. */
async function connected(args?: Parameters<typeof renderVoiceCall>[0]) {
  const setup = await renderVoiceCall(args);
  await waitFor(() => expect(setup.voice.session.say).toHaveBeenCalled());
  return setup;
}

/** The card shown when the live call couldn't start or dropped. */
const stopped = () => screen.queryByRole("heading", { name: "The live interviewer isn't connected" });

/** The live call stopped (for this reason): carries on in the read-aloud call. */
async function carryOn(reason?: RegExp) {
  const button = await screen.findByRole("button", { name: "Continue without the live interviewer" });
  if (reason) expect(screen.getByRole("alert")).toHaveTextContent(reason);
  fireEvent.click(button);
}

const rail = () => screen.getByRole("list", { name: "Questions" });
const progress = () => screen.getByText(/^Question \d of \d$/);
const lastSaid = (voice: FakeVoice) => voice.session.say.mock.lastCall?.[0] ?? "";

describe("the voice-agent interview", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    document.body.className = "";
  });

  it("gets the setup in the chosen voice, connects, and has the agent open with question 1", async () => {
    const { api, voice } = await connected();
    expect(api.voiceAgent).toHaveBeenCalledWith("s1", "cedar");
    expect(voice.setup).toBe(VOICE_SETUP);
    expect(voice.session.connect).toHaveBeenCalledTimes(1);
    expect(lastSaid(voice)).toMatch(/^\[Interview app\] The candidate is connected and ready\. .*question 1 of 3/);
    expect(lastSaid(voice)).toContain(`«${CALL_QUESTIONS[0].prompt}»`);
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(screen.getByText(/Your turn/)).toBeInTheDocument();
  });

  it("shows who is talking", async () => {
    const { voice } = await connected();
    act(() => voice.agentSays("Hi, thanks for joining."));
    expect(screen.getByRole("region", { name: "Mock interview" })).toHaveAttribute("data-state", "speaking");
    expect(screen.getByText(/Interviewer speaking/)).toBeInTheDocument();
    act(() => voice.agentStops());
    act(() => void voice.candidateStarts());
    expect(screen.getByRole("region", { name: "Mock interview" })).toHaveAttribute("data-state", "listening");
    expect(screen.getByText(/Listening/)).toBeInTheDocument();
  });

  it("shows that the interviewer is thinking until its reply is heard", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("I led a team."));
    act(() => voice.responds("resp_1"));
    const call = screen.getByRole("region", { name: "Mock interview" });
    expect(call).toHaveAttribute("data-state", "thinking");
    expect(screen.getByText("Interviewer thinking…")).toBeInTheDocument();
    act(() => voice.agentSays("What did you learn?", "resp_1"));
    expect(call).toHaveAttribute("data-state", "speaking");
    act(() => voice.agentStops());
    expect(call).toHaveAttribute("data-state", "idle");
    // A tool call's reply goes on in another one, begun while the first still plays: thinking until it is heard.
    act(() => voice.responds("resp_a"));
    act(() => voice.agentSays("Sure, next one.", "resp_a"));
    act(() => voice.responds("resp_b"));
    act(() => voice.agentStops());
    expect(call).toHaveAttribute("data-state", "thinking");
    // Nor does an older reply that is only now played stand for the newer one.
    act(() => voice.responds("resp_c"));
    act(() => voice.responds("resp_d"));
    act(() => voice.agentSays("So,", "resp_c"));
    expect(call).toHaveAttribute("data-state", "speaking");
    act(() => voice.agentStops());
    expect(call).toHaveAttribute("data-state", "thinking");
    // Cut off before it is heard: listening, not thinking.
    act(() => voice.responds("resp_2"));
    act(() => void voice.candidateStarts());
    expect(call).toHaveAttribute("data-state", "listening");
  });

  it("stops thinking when the reply ends without being heard, unless a newer one is under way", async () => {
    const { voice } = await connected();
    const call = screen.getByRole("region", { name: "Mock interview" });
    act(() => voice.candidateSays("I led a team."));
    act(() => voice.responds("resp_1"));
    act(() => voice.respondsUnheard("resp_1"));
    expect(call).toHaveAttribute("data-state", "idle");
    expect(screen.queryByText("Interviewer thinking…")).not.toBeInTheDocument();
    act(() => voice.responds("resp_2"));
    act(() => voice.responds("resp_3"));
    act(() => voice.respondsUnheard("resp_2"));
    expect(call).toHaveAttribute("data-state", "thinking");
  });

  it("starts unmuted, and shows when the candidate is muted", async () => {
    const { voice } = await connected();
    expect(voice.session.mute).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(screen.getByText("You're muted. Unmute to answer.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unmute" })).toBeInTheDocument();
    // Muted (typing, say), the interviewer's side still shows.
    act(() => voice.responds("resp_1"));
    expect(screen.getByText("Interviewer thinking…")).toBeInTheDocument();
    act(() => voice.agentSays("Go on.", "resp_1"));
    expect(screen.getByText("Interviewer speaking.")).toBeInTheDocument();
  });

  it("shows no text of what is said, on the stage or in the question list, but saves it for the report", async () => {
    const { api, voice } = await connected();
    const call = screen.getByRole("region", { name: "Mock interview" });
    const words = /desk|thanks for joining/i;
    act(() => voice.agentSays("Hi, thanks for joining."));
    expect(call).not.toHaveTextContent(words);
    let id = "";
    act(() => {
      voice.agentStops();
      id = voice.candidateStarts();
      voice.heard(id, "I ran a desk"); // being transcribed
    });
    expect(call).not.toHaveTextContent(words);
    act(() => voice.transcribed(id, "I ran a desk of four."));
    expect(call).not.toHaveTextContent(words);
    expect(rail()).not.toHaveTextContent(words);
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    expect(call).not.toHaveTextContent(words); // nor once the question is left
    expect(rail()).not.toHaveTextContent(words);
    expect(within(rail()).getByRole("img", { name: "Answered" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(await screen.findByText(FEEDBACK.summary)).toBeInTheDocument();
    expect(screen.getByText(/I ran a desk of four\./)).toBeInTheDocument();
    const saved = (await api.turns("s1")).map((t) => t.content);
    expect(saved).toEqual(expect.arrayContaining(["Hi, thanks for joining.", "I ran a desk of four."]));
  });

  it("moves on when the agent calls next_question, saving that question's turns", async () => {
    const { api, voice } = await connected();
    act(() => {
      voice.agentSays("Hi. Tell me about a time you led a team.");
      voice.candidateSays("I led a team of four on a trading project.");
    });

    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered");
    });

    expect(result).toBe(`Now on question 2 of 3. Read it as written: «${CALL_QUESTIONS[1].prompt}»`);
    expect(progress()).toHaveTextContent("Question 2 of 3");
    const first = within(rail()).getAllByRole("button")[0];
    expect(within(first).getByRole("img", { name: "Answered" })).toBeInTheDocument();
    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        [
          turn("interviewer", CALL_QUESTIONS[0].prompt, "q1"),
          turn("interviewer", "Hi. Tell me about a time you led a team.", "q1"),
          turn("candidate", "I led a team of four on a trading project.", "q1"),
        ],
        expect.objectContaining({ signal: expect.any(AbortSignal), batchId: expect.any(String) }),
      ),
    );
  });

  it("files a transcript that lands after the move under the question it answered", async () => {
    const { api, voice } = await connected();
    let late = "";
    act(() => {
      late = voice.candidateStarts(); // the candidate's last sentence, not transcribed yet
    });
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    // No batch saved so far holds a candidate turn (whatever the call's other arguments).
    const batches = vi.mocked(api.saveTurns).mock.calls.map((args) => args[1]);
    expect(batches.flat().filter((t) => t.speaker === "candidate")).toEqual([]);

    act(() => voice.transcribed(late, "So the answer is the median."));

    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        expect.arrayContaining([turn("candidate", "So the answer is the median.", "q1")]),
        expect.objectContaining({ signal: expect.any(AbortSignal), batchId: expect.any(String) }),
      ),
    );
  });

  it("marks a question skipped when the agent moves on with reason skipped", async () => {
    const { voice } = await connected();
    await act(async () => {
      await voice.handlers.nextQuestion("skipped");
    });
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img", { name: "Skipped" })).toBeInTheDocument();
  });

  it("closes after the last question once the goodbye has been spoken, then scores", async () => {
    const { api, voice } = await connected();
    for (const answer of ["Answer one.", "Answer two."]) {
      act(() => voice.candidateSays(answer));
      await act(async () => {
        await voice.handlers.nextQuestion("answered");
      });
    }
    act(() => voice.candidateSays("Three point five."));
    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered");
    });
    expect(result).toContain("The interview is over");
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    expect(voice.session.close).not.toHaveBeenCalled();

    act(() => voice.responds("resp_bye")); // the goodbye reply, after the tool's result
    act(() => voice.agentSays("That's all the questions, thanks for your time.", "resp_bye"));
    expect(voice.session.close).not.toHaveBeenCalled(); // still speaking
    act(() => {
      voice.agentStops();
      voice.audioDone("resp_bye");
    });

    await waitFor(() => expect(voice.session.close).toHaveBeenCalled());
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(await screen.findByText(FEEDBACK.summary)).toBeInTheDocument();
    const saved: TurnIn[] = vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns);
    expect(saved.filter((t) => t.speaker === "candidate").map((t) => [t.question_id, t.content])).toEqual([
      ["q1", "Answer one."],
      ["q2", "Answer two."],
      ["q5", "Three point five."],
    ]);
  });

  it("with no report of when OpenAI's answer was applied, an answer before the first move is still question 1's", async () => {
    const voice = new FakeVoice();
    voice.reportsAnswer = false; // the audio clock's start is known only as the connection began
    const { api } = await connected({ voice });
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." }),
    );
  });

  it("records that the agent is explaining: what the candidate says next is no answer", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd need a hint."));
    act(() => voice.agentSays("Think about who disagreed with you.")); // a hint: no call, nothing recorded
    act(() => voice.candidateSays("My manager did."));
    let result = "";
    await act(async () => {
      result = await voice.handlers.explainingAnswer();
    });
    expect(result).toBe(toolResults.explaining());
    expect(progress()).toHaveTextContent("Question 1 of 3");
    // Saved at once: a reload before the question is left keeps it.
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.kind)).toContain("explained"));
    act(() => voice.agentSays("A strong answer covers the situation, then what you did."));
    act(() => voice.candidateSays("Right, the situation, then what I did."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await waitFor(async () =>
      expect((await api.turns("s1")).map((t) => t.content)).toContain("Right, the situation, then what I did."),
    );
    const saved = await api.turns("s1");
    const [record, ...more] = saved.filter((t) => t.kind === "explained");
    expect(more).toEqual([]);
    expect(record).toMatchObject({ speaker: "interviewer", question_id: "q1", attempt_id: saved[0].attempt_id });
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "I'd need a hint. My manager did." });
  });

  it("lets the agent explain only once the record is saved, so a reload after a failed save still has it", async () => {
    const api = fakeInterviewApi();
    const { voice, unmount } = await connected({ api });
    const store = api.saveTurns;
    let down = true;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      if (down) throw new Error("offline");
      return store(...args);
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    await call();
    expect(result).toBe(toolResults.notRecorded());
    down = false;
    await call();
    expect(result).toBe(toolResults.explaining());
    expect((await api.turns("s1")).filter((t) => t.kind === "explained")).toHaveLength(1);
    unmount(); // reloaded while the agent explains
    const again = await connected({ api });
    act(() => again.voice.candidateSays("So I say what I did."));
    await act(async () => {
      await again.voice.handlers.nextQuestion("answered");
    });
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("So I say what I did."));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({});
  });

  it("never has it explained unrecorded: after three failed saves the agent is told to move on", async () => {
    const api = fakeInterviewApi();
    const { voice, unmount } = await connected({ api });
    const store = api.saveTurns;
    api.saveTurns = vi.fn(async () => {
      throw new Error("offline");
    });
    const results: string[] = [];
    for (let i = 0; i < 3; i++) await act(async () => void results.push(await voice.handlers.explainingAnswer()));
    expect(results).toEqual([toolResults.notRecorded(), toolResults.notRecorded(), toolResults.cannotExplain()]);
    expect(results.join()).not.toContain(toolResults.explaining());
    unmount(); // reloaded with nothing explained: what they say is their own answer
    api.saveTurns = store;
    const again = await connected({ api });
    act(() => again.voice.candidateSays("I led the migration."));
    await act(async () => {
      await again.voice.handlers.nextQuestion("answered");
    });
    await waitFor(async () =>
      expect(Object.values(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS))).toEqual(["I led the migration."]),
    );
  });

  it("keeps an answer given between a failed save and the one that worked", async () => {
    const api = fakeInterviewApi();
    const { voice } = await connected({ api });
    const store = api.saveTurns;
    api.saveTurns = vi.fn(async () => {
      throw new Error("offline");
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    await call();
    expect(result).toBe(toolResults.notRecorded());
    act(() => voice.candidateSays("Wait: I led the migration."));
    api.saveTurns = store;
    await call();
    expect(result).toBe(toolResults.explaining());
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await waitFor(async () =>
      expect(Object.values(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS))).toEqual([
        "Wait: I led the migration.",
      ]),
    );
  });

  it("takes a record that was stored though its save failed as it is, never a second one", async () => {
    const api = fakeInterviewApi();
    const { voice } = await connected({ api });
    const store = api.saveTurns;
    const read = api.turns;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      await store(...args);
      if (args[1].some((t) => t.kind === "explained")) throw new Error("timed out");
    });
    let unreadable = true;
    api.turns = vi.fn(async (...args: Parameters<typeof read>) => {
      if (unreadable) throw new Error("offline");
      return read(...args);
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    await call();
    expect(result).toBe(toolResults.notRecorded()); // nothing says whether it landed
    unreadable = false;
    await call();
    expect(result).toBe(toolResults.explaining());
    expect((await read("s1")).filter((t) => t.kind === "explained")).toHaveLength(1);
  });

  it("stores one record when a save that timed out lands after all, during the next try", async () => {
    const api = fakeInterviewApi();
    const { voice } = await connected({ api });
    const store = api.saveTurns;
    let late: Parameters<typeof store> | undefined;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      if (!args[1].some((t) => t.kind === "explained")) return store(...args);
      if (!late) {
        late = args;
        throw new Error("timed out");
      }
      await store(...late);
      return store(...args);
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    await call();
    expect(result).toBe(toolResults.notRecorded()); // the server has nothing yet
    await call();
    expect(result).toBe(toolResults.explaining());
    expect((await api.turns("s1")).filter((t) => t.kind === "explained")).toEqual([late![1][0]]);
  });

  it("keeps an answer given while the record waits for an earlier save", async () => {
    const api = fakeInterviewApi();
    const { voice } = await connected({ api });
    const store = api.saveTurns;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      await held;
      return store(...args);
    });
    await act(async () => {
      await voice.handlers.nextQuestion("skipped"); // the first question's save hangs
    });
    let result = "";
    let asked: Promise<void> = Promise.resolve();
    act(() => void (asked = voice.handlers.explainingAnswer().then((r) => void (result = r))));
    await new Promise((resolve) => setTimeout(resolve, 20));
    act(() => voice.candidateSays("Wait: I led the migration."));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await act(async () => {
      release();
      await asked;
    });
    expect(result).toBe(toolResults.explaining());
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await waitFor(async () =>
      expect(Object.values(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS))).toEqual([
        "Wait: I led the migration.",
      ]),
    );
  });

  it("explains once a retry is stored, though the server can't be read back", async () => {
    const api = fakeInterviewApi();
    const { voice } = await connected({ api });
    const store = api.saveTurns;
    let down = true;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      if (down && args[1].some((t) => t.kind === "explained")) throw new Error("offline");
      return store(...args);
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    await call();
    expect(result).toBe(toolResults.notRecorded());
    down = false;
    const read = api.turns;
    api.turns = vi.fn(async () => {
      throw new Error("offline");
    });
    await call();
    expect(result).toBe(toolResults.explaining());
    expect((await read("s1")).filter((t) => t.kind === "explained")).toHaveLength(1);
  });

  it("explains as soon as the first save is stored, without reading it back", async () => {
    const { api, voice } = await connected();
    api.turns = vi.fn(() => new Promise<never>(() => {})); // hangs
    let result = "";
    await act(async () => {
      void voice.handlers.explainingAnswer().then((r) => (result = r));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(result).toBe(toolResults.explaining());
  });

  it("stores one record when a save lands after a reload", async () => {
    const api = fakeInterviewApi();
    const { voice, unmount } = await connected({ api });
    const store = api.saveTurns;
    let late: Parameters<typeof store> | undefined;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      if (!args[1].some((t) => t.kind === "explained")) return store(...args);
      late = args;
      throw new Error("timed out");
    });
    await act(async () => void (await voice.handlers.explainingAnswer()));
    unmount();
    api.saveTurns = store;
    const again = await connected({ api });
    await act(async () => void (await again.voice.handlers.explainingAnswer()));
    await store(...late!);
    expect((await api.turns("s1")).filter((t) => t.kind === "explained")).toHaveLength(1);
  });

  it("sends a visit's record under the same id every time, and another question's under its own", async () => {
    const attempt = crypto.randomUUID();
    const id = await explanationBatchId("q1", attempt);
    expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(await explanationBatchId("q1", attempt)).toBe(id);
    expect(await explanationBatchId("q2", attempt)).not.toBe(id);
    expect(await explanationBatchId("q1", crypto.randomUUID())).not.toBe(id);
  });

  it("counts failed saves for each visit apart", async () => {
    const { api, voice } = await connected();
    const store = api.saveTurns;
    api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
      if (args[1].some((t) => t.kind === "explained")) throw new Error("offline");
      return store(...args);
    });
    let result = "";
    const call = () => act(async () => void (result = await voice.handlers.explainingAnswer()));
    for (let i = 0; i < 3; i++) await call();
    expect(result).toBe(toolResults.cannotExplain());
    await act(async () => {
      await voice.handlers.nextQuestion("skipped");
    });
    await call();
    expect(result).toBe(toolResults.notRecorded());
  });

  it.each(["moves on", "moves on and comes back", "ends the interview"])(
    "records nothing if the candidate %s while the record waits for an earlier save",
    async (does) => {
      const api = fakeInterviewApi();
      const { voice } = await connected({ api });
      const store = api.saveTurns;
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      api.saveTurns = vi.fn(async (...args: Parameters<typeof store>) => {
        await held;
        return store(...args);
      });
      act(() => voice.candidateSays("My answer to one."));
      const go = (i: number) => userEvent.click(within(rail()).getAllByRole("button")[i]);
      await act(async () => {
        await voice.handlers.nextQuestion("answered"); // the first question's save hangs
      });
      let result = "";
      let asked: Promise<void> = Promise.resolve();
      act(() => void (asked = voice.handlers.explainingAnswer().then((r) => void (result = r))));
      await act(async () => {}); // accepted: it waits for the save
      expect(result).toBe("");
      if (does === "ends the interview") {
        await act(async () => void (await voice.handlers.endInterview()));
      } else {
        await go(2);
        if (does !== "moves on") await go(1);
      }
      await act(async () => {
        release();
        await asked;
      });
      expect(result).not.toBe(toolResults.explaining());
      expect((await api.turns("s1")).map((t) => t.content)).toContain("My answer to one.");
      expect((await api.turns("s1")).map((t) => t.kind)).not.toContain("explained");
    },
  );

  it("records no explanation from a reply begun before the candidate moved, nor once the interview is over", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer to one."));
    act(() => voice.responds("resp_old"));
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    let result = "";
    await act(async () => {
      result = await voice.handlers.explainingAnswer({ responseId: "resp_old" });
    });
    expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    await act(async () => {
      await voice.handlers.endInterview();
      result = await voice.handlers.explainingAnswer({ responseId: "resp_old" });
    });
    expect(result).toBe(toolResults.over());
    act(() => voice.agentReplies("resp_bye", "Thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect((await api.turns("s1")).map((t) => t.kind)).not.toContain("explained");
  });

  it("ends early when the agent calls end_interview after the candidate confirms", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd like to stop here."));
    let result = "";
    await act(async () => {
      result = await voice.handlers.endInterview();
    });
    expect(result).toContain("at the candidate's request");
    act(() => voice.agentReplies("resp_bye", "No problem, thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it.each(["End", "a drop"])(
    "on %s mid-way through an interviewer follow-up, the words it got to are saved",
    async (ending) => {
      const { api, voice } = await connected();
      act(() => voice.candidateSays("The expected value is three point five."));
      act(() => voice.responds("resp_follow"));
      let line = "";
      act(() => {
        line = voice.agentLineStarts("resp_follow");
      });
      act(() => voice.agentLineSoFar(line, "Why does symmetry"));
      if (ending === "End") await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      else act(() => voice.events.disconnected?.());
      // End waits a while (DRAIN_MS) for the line's transcript to complete; it never does.
      await waitFor(
        async () =>
          expect((await api.turns("s1")).find((t) => t.content === "Why does symmetry")?.speaker).toBe("interviewer"),
        { timeout: 8000 },
      );
      if (ending === "End") await waitFor(() => expect(api.complete).toHaveBeenCalled());
    },
    10_000,
  );

  it("Skip tells the agent where the candidate went", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(voice.session.interrupt).toHaveBeenCalled();
    expect(lastSaid(voice)).toContain("skipped question 1");
    expect(lastSaid(voice)).toContain(`Read question 2 of 3 now, as written: «${CALL_QUESTIONS[1].prompt}»`);
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("skipping the last open question closes the interview", async () => {
    const { voice } = await connected();
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(lastSaid(voice)).toContain("the last one. The interview is over");
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
  });

  it("after Skip on the last question, a reply begun before the server has the message isn't taken for the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    voice.holdAppMessages = true; // the skip is on its way to the server
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    act(() => voice.agentReplies("resp_old", "Take your time with this one.")); // already in flight
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    act(() => voice.confirmAppMessages());
    voice.holdAppMessages = false;
    act(() => voice.appReplies("resp_bye", "That's the interview, thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("after Skip on the last question is acknowledged, a reply to earlier speech plays and the call waits for the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    act(() => voice.candidateSays("Hmm, let me think.")); // its reply is still to come
    voice.holdAppMessages = true;
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    act(() => voice.confirmAppMessages()); // the server has the skip
    voice.holdAppMessages = false;
    act(() => voice.agentReplies("resp_speech", "Take your time.")); // the reply to the speech
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    act(() => voice.appReplies("resp_bye", "That's the interview, thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("after Skip on the last question, one reply to both a typed answer and the skip isn't the goodbye: the goodbye is asked for after it", async () => {
    const { api, voice } = await connected();
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Typed on three.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    // Both requests were queued behind a reply under way: the server answers them with one reply.
    act(() => {
      voice.respondsToApp("resp_both", voice.said, undefined, true);
      voice.agentSays("Good point about the typed answer. Anything to add?", "resp_both");
      voice.agentStops();
      voice.audioDone("resp_both");
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled(); // it may only answer the typed answer
    expect(voice.session.close).not.toHaveBeenCalled();
    expect(lastSaid(voice)).toBe(appMessages.wrapUp()); // the goodbye, asked for on its own
    act(() => voice.appReplies("resp_bye", "That's the interview, thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  /** Turns an earlier page saved: each question's marker and answer, in one attempt. */
  const savedAnswers = (answers: Record<string, string>): TurnIn[] =>
    CALL_QUESTIONS.flatMap((q) =>
      answers[q.id]
        ? [
            { speaker: "interviewer" as const, content: askedText(q), question_id: q.id, attempt_id: `before_${q.id}` },
            { speaker: "candidate" as const, content: answers[q.id], question_id: q.id, attempt_id: `before_${q.id}` },
          ]
        : [],
    );

  it("a reload mid-interview picks up at the first unanswered question, and End without a word scores what was saved", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", savedAnswers({ q1: "Answer one." }));
    const { voice } = await connected({ api });
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(lastSaid(voice)).toBe(appMessages.resumed(1, CALL_QUESTIONS[1], 3)); // not a fresh start
    expect(within(rail()).getAllByRole("button")[0]).toHaveAccessibleName(/answered/i);
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled(); // not sent back to set-up as if nothing was said
    const turns = await api.turns("s1");
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
    // Nothing said before the reload is saved again.
    expect(turns.filter((t) => t.content === "Answer one.")).toHaveLength(1);
  });

  it("a reload with every question answered picks up on the last, carrying on with its saved attempt: End keeps every answer", async () => {
    const api = fakeInterviewApi();
    const all = { q1: "Answer one.", q2: "Answer two.", q5: "Answer three." };
    await api.saveTurns("s1", savedAnswers(all));
    await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    // No fresh attempt at question 3 replaced its answer with nothing.
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual(all);
  });

  it("after a reload, an answer to the question on screen adds to its saved attempt", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", savedAnswers({ q1: "Answer one.", q2: "Part one." }));
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: "before_q5" },
    ]);
    const { voice } = await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3"); // asked, never answered
    act(() => voice.candidateSays("Answer three."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q2: "Part one.",
      q5: "Answer three.",
    });
  });

  it("after a reload of rows saved with no attempt ids, an answer adds to the legacy attempt as a reload reads it", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[1]), question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
    ]);
    const { voice } = await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    act(() => voice.candidateSays("Answer three."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const turns = await api.turns("s1");
    // Carried on under a real attempt, with its own marker saved before it.
    const marker = turns.findLast((t) => t.question_id === "q5" && t.content === askedText(CALL_QUESTIONS[2]));
    expect(marker?.attempt_id).toBeTruthy();
    expect(turns.find((t) => t.content === "Answer three.")?.attempt_id).toBe(marker?.attempt_id);
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q2: "Part one.",
      q5: "Answer three.",
    });
  });

  it("after a reload of rows saved with no attempt ids, End with nothing new said saves nothing again", async () => {
    const api = fakeInterviewApi();
    const legacy: TurnIn[] = [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
    ];
    await api.saveTurns("s1", legacy);
    await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const turns = await api.turns("s1");
    // The legacy rows stand as they were: no answer is copied into a new attempt.
    expect(turns.map((t) => [t.speaker, t.content, t.question_id, t.attempt_id ?? null])).toEqual(
      legacy.map((t) => [t.speaker, t.content, t.question_id, null]),
    );
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({ q1: "Answer one.", q2: "Answer two." });
  });

  it("after a reload of rows with several earlier visits and no attempt ids, End with nothing new said saves nothing again", async () => {
    const api = fakeInterviewApi();
    const legacy: TurnIn[] = [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[1]), question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "First visit.", question_id: "q5", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "Second visit.", question_id: "q5", attempt_id: null },
    ];
    await api.saveTurns("s1", legacy);
    await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const turns = await api.turns("s1");
    // An earlier visit's marker isn't a revisit: nothing is copied into a new attempt.
    expect(turns.map((t) => [t.speaker, t.content, t.question_id, t.attempt_id ?? null])).toEqual(
      legacy.map((t) => [t.speaker, t.content, t.question_id, null]),
    );
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q2: "Answer two.",
      q5: "Second visit.",
    });
  });

  it("after a reload of rows with no attempt ids, the interviewer speaking alone doesn't save the old answer again", async () => {
    const api = fakeInterviewApi();
    const legacy: TurnIn[] = [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q5", attempt_id: null },
    ];
    await api.saveTurns("s1", legacy);
    const { voice } = await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    act(() => voice.agentSays("Welcome back, carry on whenever you're ready.")); // the reconnect's greeting
    act(() => voice.agentSays(askedText(CALL_QUESTIONS[2]))); // a reading: a line, not a marker
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const turns = await api.turns("s1");
    // The legacy rows stand, and only what the interviewer said is new: no marker, no copied answer.
    expect(
      turns.slice(0, legacy.length).map((t) => [t.speaker, t.content, t.question_id, t.attempt_id ?? null]),
    ).toEqual(legacy.map((t) => [t.speaker, t.content, t.question_id, null]));
    expect(turns.slice(legacy.length).map((t) => [t.speaker, t.kind, t.content])).toEqual([
      ["interviewer", "line", "Welcome back, carry on whenever you're ready."],
      ["interviewer", "line", askedText(CALL_QUESTIONS[2])],
    ]);
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({ q1: "Answer one.", q2: "Answer two.", q5: "Part one." });
  });

  it("after a reload of rows with no attempt ids, a turn reported after a revisit stays with the attempt it began in", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[1]), question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q5", attempt_id: null },
    ]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { voice } = await connected({ api });
      expect(progress()).toHaveTextContent("Question 3 of 3");
      const late = voice.candidateStarts(); // begun on the resumed attempt
      act(() => voice.candidateStops(late));
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // away
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // and back: a fresh attempt
      // The transcript is slow: the revisit put question 3 on screen again, so
      // the resumed attempt's marker and copied answer are saved, before the
      // revisit's marker, which waits behind the turn still being transcribed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      const saving = await api.turns("s1");
      expect(saving.filter((t) => t.content === askedText(CALL_QUESTIONS[2]) && t.attempt_id)).toHaveLength(1);
      expect(saving.at(-1)).toMatchObject({ speaker: "candidate", content: "Part one." });
      act(() => voice.transcribed(late, "Part two.")); // reported only now
    } finally {
      vi.useRealTimers();
    }
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const turns = await api.turns("s1");
    const markers = turns.filter((t) => t.content === askedText(CALL_QUESTIONS[2]));
    const [, resumed, revisit] = markers.map((t) => t.attempt_id);
    expect(resumed).toBeTruthy();
    expect(revisit).toBeTruthy();
    expect(resumed).not.toBe(revisit);
    expect(turns.find((t) => t.content === "Part two.")?.attempt_id).toBe(resumed);
    expect(turns.findIndex((t) => t.attempt_id === revisit)).toBeGreaterThan(
      turns.findIndex((t) => t.content === "Part two."),
    );
    // A reload reads each revisit with nothing said as keeping the answer
    // before it: question 1's, and question 3's resumed one with its late words.
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q2: "Answer two.",
      q5: "Part one. Part two.",
    });
  });

  it("after a reload of an answer saved with no marker followed by a blank row, the answer stands and End scores it", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "   ", question_id: "q1", attempt_id: null },
    ]);
    await connected({ api });
    expect(progress()).toHaveTextContent("Question 2 of 3"); // the first is answered: resumes after it
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("after a reload of answers saved with no markers, an answer adds to the one on screen as a reload reads it", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q5", attempt_id: null },
    ]);
    const { voice } = await connected({ api });
    expect(progress()).toHaveTextContent("Question 3 of 3"); // all answered: the last
    act(() => voice.candidateSays("Part two."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q2: "Answer two.",
      q5: "Part one. Part two.",
    });
  });

  it("picking a question in the list tells the agent to ask it", async () => {
    const { voice } = await connected();
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    expect(voice.session.interrupt).toHaveBeenCalled();
    expect(lastSaid(voice)).toContain(
      `picked question 3 of 3 on screen. Acknowledge the move in a few words, then read it as written: «${CALL_QUESTIONS[2].prompt}»`,
    );
    expect(progress()).toHaveTextContent("Question 3 of 3");
  });

  it("going back to an answered question asks it again, and the new answer replaces the old", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("First try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(lastSaid(voice)).toContain("to answer it again");
    act(() => voice.candidateSays("Second try."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Second try." });
  });

  it("ending on a revisited question with nothing new said scores its earlier answer", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("First try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1, says nothing
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img")).toHaveAccessibleName("Answered");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalledWith("/interview"); // scored, not sent back to set-up
    const saved = await api.turns("s1");
    // The revisit's marker is saved, and the answer still stands (as the
    // backend's `graded_transcript` reads it too): opening a question doesn't erase it.
    expect(saved.filter((t) => t.content === askedText(CALL_QUESTIONS[0]))).toHaveLength(2);
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "First try." });
  });

  it("skipping a revisited question with nothing new said keeps its earlier answer", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("First try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1, says nothing
    await act(async () => {
      await voice.handlers.nextQuestion("skipped");
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img")).toHaveAccessibleName("Answered");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "First try." });
  });

  it("Ask again has the agent repeat the current question", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Ask again/ }));
    expect(lastSaid(voice)).toContain("Read question 1 of 3 again, word for word");
  });

  it("Mute and Unmute toggle the microphone", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(/You're muted/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(false);
  });

  it("Mute stays available during the wrap-up, and muting doesn't cut the goodbye off", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(true);
    expect(voice.session.close).not.toHaveBeenCalled(); // the goodbye goes on
    expect(api.complete).not.toHaveBeenCalled();
    act(() => voice.agentReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("the question list can't be used while connecting or once the interview is ending", async () => {
    const voice = new FakeVoice();
    let up!: () => void;
    voice.connectWaitsFor = new Promise<void>((r) => (up = r));
    await renderVoiceCall({ voice });
    const other = () => within(rail()).getAllByRole("button")[1];
    expect(other()).toHaveAttribute("aria-disabled", "true");
    expect(other()).toHaveAttribute("title", "Connecting…");
    await act(async () => up());
    await waitFor(() => expect(other()).not.toHaveAttribute("aria-disabled"));
    expect(other()).toHaveAttribute("title", "Go to this question");

    await act(async () => {
      await voice.handlers.endInterview();
    });
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    expect(other()).toHaveAttribute("aria-disabled", "true");
    expect(other()).toHaveAttribute("title", "The interview is ending");
    await userEvent.click(other());
    expect(progress()).toHaveTextContent("Question 1 of 3"); // nothing happens
  });

  it("Type instead mutes the microphone and Unmute still works", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: "Type instead" }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unmute" }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(false);
  });

  it("sends a typed answer as the candidate's turn", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "It is $3.5$");
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("It is $3.5$");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    expect(voice.session.sendText).toHaveBeenCalledWith("It is $3.5$", expect.stringMatching(/^typed_/), 0); // stamped: the screen it was typed on
  });

  it("a typed answer stays with the question it was sent on, however late the server's copy shows up", async () => {
    const voice = new FakeVoice();
    voice.holdTyped = true;
    const { api } = await connected({ voice });
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Typed on one");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2, before the history has it
    act(() => voice.releaseTyped());
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Typed on one" });
  });

  it("a typed answer the server never echoed before a drop is handed over and saved", async () => {
    const voice = new FakeVoice();
    voice.holdTyped = true;
    const { api } = await connected({ voice });
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Typed, then the line dropped");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    act(() => voice.events.disconnected?.());
    await carryOn();
    await waitFor(() =>
      expect(vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns)).toContainEqual(
        turn("candidate", "Typed, then the line dropped", "q1"),
      ),
    );
  });

  it("a reply begun on a question is filed there, even if its first line shows up after a jump", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    act(() => voice.responds("resp_old")); // the interviewer starts replying on question 1
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
    act(() => voice.agentSays("Good, that's right.", "resp_old"));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(saved.find((t) => t.content === "Good, that's right.")?.question_id).toBe("q1");
  });

  it("a question jumped away from before its transcript landed shows as answered once it lands", async () => {
    const { voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jumps on before it is transcribed
    const status = () => within(within(rail()).getAllByRole("button")[0]).getByRole("img");
    expect(status()).toHaveAccessibleName("Skipped");
    act(() => voice.transcribed(id, "Three point five."));
    expect(status()).toHaveAccessibleName("Answered");
    expect(screen.getByText("1/3")).toBeInTheDocument();
  });

  it("a question answered, left through the list and gone back to, still shows its answer", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    const status = () => within(within(rail()).getAllByRole("button")[0]).getByRole("img");
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // no next_question
    expect(status()).toHaveAccessibleName("Answered");
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to it
    expect(status()).toHaveAccessibleName("Answered"); // nothing new said: the answer stands
    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(voice.session.say.mock.calls.at(-1)?.[0]).toBe(appMessages.jumped(0, CALL_QUESTIONS[0], 3, true));
  });

  it("a question revisited and left with nothing said again keeps its answer, and a new answer replaces it", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    const status = () => within(within(rail()).getAllByRole("button")[0]).getByRole("img");
    expect(status()).toHaveAccessibleName("Answered");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1
    expect(status()).toHaveAccessibleName("Answered"); // nothing said yet: the answer stands
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // leaves it, still nothing said
    expect(status()).toHaveAccessibleName("Answered");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    // Going back once more: the agent hears it was answered, as a save reads it.
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(voice.session.say.mock.calls.at(-1)?.[0]).toBe(appMessages.jumped(0, CALL_QUESTIONS[0], 3, true));
    act(() => voice.candidateSays("Answer again."));
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    expect(status()).toHaveAccessibleName("Answered");
    expect(screen.getByText("1/3")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer again." }); // replaced
  });

  it("a transcription that fails after the candidate moved on shows the words heard as the answer at once", async () => {
    const { voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
      voice.heard(id, "My partial answer");
      voice.candidateStops(id);
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // moved on before the transcript
    const status = () => within(within(rail()).getAllByRole("button")[0]).getByRole("img");
    act(() => voice.events.transcriptFailed?.(id)); // the failure alone: no history event follows
    expect(status()).toHaveAccessibleName("Answered");
  });

  it("stays muted through a reconnect: the new microphone track is muted before it connects", async () => {
    const api = fakeInterviewApi();
    const voice = new FakeVoice();
    const ui = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewCall
            sessionId="s1"
            voice="cedar"
            api={api}
            speaker={fakeSpeaker()}
            recognition={null}
            voiceSession={voice.factory}
          />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(ui("visible"));
    await waitFor(() => expect(voice.session.say).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: /^Mute/ }));
    expect(voice.session.mute).toHaveBeenLastCalledWith(true);
    const mutes = voice.session.mute.mock.calls.length;
    rerender(ui("hidden"));
    rerender(ui("visible"));
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalledTimes(2));
    // The new session is muted, before it connects (the SDK mutes its new track before the offer).
    expect(voice.session.mute.mock.calls.slice(mutes)).toEqual([[true]]);
    expect(voice.session.mute.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      voice.session.connect.mock.invocationCallOrder[1],
    );
    expect(screen.getByRole("button", { name: /Unmute/ })).toBeInTheDocument();
  });

  it("End interview stops the call and scores what was said", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("A partial answer."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(voice.session.close).toHaveBeenCalled());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(api.saveTurns).toHaveBeenCalledWith(
      "s1",
      expect.arrayContaining([turn("candidate", "A partial answer.", "q1")]),
      expect.objectContaining({ signal: expect.any(AbortSignal), batchId: expect.any(String) }),
    );
  });

  it("ending before saying anything goes back to setup without scoring", async () => {
    const { api } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview"));
    expect(api.complete).not.toHaveBeenCalled();
  });

  it("falls back to the read-aloud call when the voice agent isn't configured", async () => {
    const api = fakeInterviewApi({ voiceAgent: vi.fn(async () => Promise.reject(new Error("503"))) });
    const { speaker } = await renderVoiceCall({ api });
    await carryOn(/couldn't start\./);
    await waitFor(() => expect(speaker.play).toHaveBeenCalled());
    expect(api.speech).toHaveBeenCalledWith("s1", "q1", "cedar", "first");
  });

  it("falls back when the microphone or connection is refused", async () => {
    const voice = new FakeVoice();
    voice.connectError = new Error("Permission denied");
    await renderVoiceCall({ voice });
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toBeInTheDocument();
  });

  it("carries on in read-aloud mode at the same question when the connection drops", async () => {
    const { api, voice, speaker } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());

    await carryOn(/connection dropped\./);
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img", { name: "Answered" })).toBeInTheDocument();
    await waitFor(() => expect(api.speech).toHaveBeenCalledWith("s1", "q2", "cedar", "none"));
    expect(speaker.play).toHaveBeenCalled();
  });
});

describe("the voice-agent interview: when the live interviewer can't start or drops", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    saveOpenAIKey("sk-student");
  });
  const retry = () => userEvent.click(screen.getByRole("button", { name: "Try again" }));
  const keyLink = () => screen.queryByRole("link", { name: "Enter your OpenAI key" });

  it("a failed start says why and switches to nothing by itself; Try again connects, unmuted", async () => {
    const voice = new FakeVoice();
    voice.connectError = new Error("something nobody foresaw");
    const { api, speaker } = await renderVoiceCall({ voice });
    expect(await screen.findByRole("alert")).toHaveTextContent("The voice interviewer couldn't start.");
    expect(keyLink()).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Mock interview" })).not.toBeInTheDocument();
    expect(speaker.play).not.toHaveBeenCalled();
    expect(api.speech).not.toHaveBeenCalled();

    voice.connectError = null;
    await retry();
    expect(await screen.findByRole("button", { name: "Mute" })).toBeEnabled();
    expect(stopped()).not.toBeInTheDocument();
    expect(voice.session.mute).not.toHaveBeenCalled();
    expect(lastSaid(voice)).toBe(appMessages.ready(CALL_QUESTIONS[0], 3)); // it never began: a normal start
    expect(api.complete).not.toHaveBeenCalled();
  });

  it.each([
    ["the microphone isn't allowed", new DOMException("", "NotAllowedError"), "didn't allow the microphone. Allow it"],
    ["there is no microphone", new DOMException("", "NotFoundError"), "No microphone was found. Connect one"],
    ["the microphone is taken", new DOMException("", "NotReadableError"), "Another app may be using it"],
    ["our API can't be reached", new TypeError("Failed to fetch"), "Check your internet connection"],
    ["the line drops while connecting", new DOMException("", "NetworkError"), "Check your internet connection"],
    ["the call limit is reached", new ApiError(429, "Too many voice calls"), "You've reached the limit of live calls"],
    ["the service is busy", new ApiError(503, "Busy"), "The live interviewer is unavailable just now"],
    ["OpenAI fails", new ApiError(502, "Bad gateway"), "The live interviewer is unavailable just now"],
    ["the student is signed out", new ApiError(401, "Not signed in"), "You've been signed out. Sign in again"],
  ])("says so when %s", async (_, error, reason) => {
    const voice = new FakeVoice();
    voice.connectError = error;
    await renderVoiceCall({ voice });
    expect(await screen.findByRole("alert")).toHaveTextContent(reason);
    expect(keyLink()).not.toBeInTheDocument();
  });

  it.each([
    ["when the call is opened", {}],
    ["before the call", { voiceAgent: vi.fn(async () => Promise.reject(new ApiError(424, "Rejected"))) }],
  ])("a key rejected %s links to where it is entered", async (_, overrides) => {
    const voice = new FakeVoice();
    voice.connectError = new ApiError(424, "Our API refused the voice call");
    await renderVoiceCall({ voice, api: fakeInterviewApi(overrides) });
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept your key.");
    expect(keyLink()).toHaveAttribute("href", "/interview?return=s1&voice=cedar#openai-key");
    // Back here with another key: only the choice is left.
    act(() => saveOpenAIKey("sk-replaced"));
    expect(keyLink()).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("You've entered a new key.");
  });

  it("so does a missing key", async () => {
    clearOpenAIKey();
    const api = fakeInterviewApi({ voiceAgent: vi.fn(async () => Promise.reject(new ApiError(503, "No key"))) });
    await renderVoiceCall({ api });
    expect(await screen.findByRole("alert")).toHaveTextContent("needs your OpenAI key");
    expect(keyLink()).toBeInTheDocument();
  });

  it("after a drop, Try again picks up on the same question with everything said kept, unmuted", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await userEvent.click(within(rail()).getAllByRole("button")[2]); // question 3, question 2 not visited
    act(() => voice.candidateSays("Half of three."));
    act(() => voice.events.disconnected?.());
    expect(await screen.findByRole("alert")).toHaveTextContent("The voice connection dropped.");
    expect(api.complete).not.toHaveBeenCalled();

    voice.session.say.mockClear();
    voice.history = []; // a new call
    await retry();
    await waitFor(() => expect(voice.session.say).toHaveBeenCalled());
    expect(lastSaid(voice)).toBe(appMessages.resumed(2, CALL_QUESTIONS[2], 3));
    expect(progress()).toHaveTextContent("Question 3 of 3");
    expect(voice.session.mute).not.toHaveBeenCalled();
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img", { name: "Answered" })).toBeInTheDocument();

    act(() => voice.candidateSays("The other half."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({
      q1: "Answer one.",
      q5: "Half of three. The other half.",
    });
    expect(saved.filter((t) => t.content === "Answer one.")).toHaveLength(1); // saved once
  });

  it("Try again stays muted, and keeps unsent typed words, if the student had muted and typed", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ })); // mutes
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Not sent yet");
    act(() => voice.events.disconnected?.());
    await screen.findByRole("alert");
    voice.session.mute.mockClear();
    await retry();
    expect(await screen.findByRole("button", { name: "Unmute" })).toBeInTheDocument();
    await waitFor(() => expect(voice.session.mute).toHaveBeenCalledWith(true));
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("Not sent yet");
  });

  it("Try again keeps a sentence that was still being heard when the call dropped", async () => {
    const { api, voice } = await connected();
    act(() => voice.heard(voice.candidateStarts(), "I would hedge with")); // no final transcript ever comes
    act(() => voice.events.disconnected?.());
    await screen.findByRole("alert");
    voice.session.say.mockClear();
    voice.history = []; // a new call
    await retry();
    await waitFor(() => expect(voice.session.say).toHaveBeenCalled());
    act(() => voice.candidateSays("futures."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "I would hedge with futures." });
  });

  it.each(["saved", "not saved yet"])("Try again says when the student is signed out: answers %s", async (kept) => {
    const { api, voice } = await connected();
    const signedOut = async () => Promise.reject(new ApiError(401, "Not signed in"));
    if (kept !== "saved") vi.mocked(api.saveTurns).mockImplementation(signedOut);
    act(() => voice.candidateSays("Answer one."));
    act(() => voice.events.disconnected?.());
    await screen.findByRole("alert");
    vi.mocked(api.turns).mockImplementation(signedOut);
    await retry();
    expect(await screen.findByText(/You've been signed out. Sign in again/)).toBeInTheDocument();
    expect(stopped()).toBeInTheDocument();
  });

  it("going to enter a key and coming back keeps what was said, the unsent words and the mute", async () => {
    const { api, voice, hide, show } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ })); // mutes
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Not sent yet");
    act(() => voice.events.disconnected?.());
    await screen.findByRole("alert");
    voice.connectError = new ApiError(424, "Rejected");
    await retry();
    await waitFor(() => expect(keyLink()).toBeInTheDocument());

    hide(); // to the key field: Next.js hides this page, it doesn't unmount it
    act(() => saveOpenAIKey("sk-replaced"));
    show();
    voice.connectError = null;
    voice.session.mute.mockClear();
    await retry();
    expect(await screen.findByRole("button", { name: "Unmute" })).toBeInTheDocument();
    await waitFor(() => expect(voice.session.mute).toHaveBeenCalledWith(true));
    expect(screen.getByRole("textbox", { name: "Type your answer" })).toHaveValue("Not sent yet");
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("Try again waits until what was said is saved", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    const save = vi.mocked(api.saveTurns);
    const real = save.getMockImplementation()!;
    save.mockImplementation(async () => Promise.reject(new Error("offline")));
    act(() => voice.events.disconnected?.());
    await screen.findByRole("alert");
    await retry();
    expect(await screen.findByText(/Couldn't reconnect\. Check your connection/)).toBeInTheDocument();
    expect(stopped()).toBeInTheDocument();

    save.mockImplementation(real);
    await retry();
    await waitFor(() => expect(stopped()).not.toBeInTheDocument());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("after a drop, continuing without the live interviewer keeps the answers", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    act(() => voice.events.disconnected?.());
    await carryOn(/connection dropped/);
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("Answer one.");
  });
});

describe("the voice-agent interview: ending, drops and slow starts", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    document.body.className = "";
  });

  const savedCandidate = (api: ReturnType<typeof fakeInterviewApi>, content: string) =>
    vi
      .mocked(api.saveTurns)
      .mock.calls.findIndex(([, turns]) => turns.some((t) => t.speaker === "candidate" && t.content === content));

  it("End keeps the line open until the candidate's last words are transcribed, and saves them before scoring", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts(); // the candidate's only answer, still being spoken
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));

    expect(voice.session.mute).toHaveBeenLastCalledWith(true); // stops listening
    expect(voice.session.endTurn).toHaveBeenCalled(); // commits what was said
    expect(voice.session.close).not.toHaveBeenCalled();
    expect(screen.getByText("Saving your answers…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /End interview/ })).toBeDisabled();
    expect(api.complete).not.toHaveBeenCalled();

    act(() => voice.transcribed(id, "My only answer."));

    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(voice.session.close).toHaveBeenCalled();
    const saved = savedCandidate(api, "My only answer.");
    expect(saved).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(api.saveTurns).mock.invocationCallOrder[saved]).toBeLessThan(
      vi.mocked(api.complete).mock.invocationCallOrder[0],
    );
  });

  it("End keeps listening for speech whose start the server hasn't reported yet, and saves it before scoring", async () => {
    endTiming.graceMs = 300;
    const { api, voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await new Promise((r) => setTimeout(r, 50)); // the speech-start event is still on its way
    expect(voice.session.close).not.toHaveBeenCalled(); // the line is still open for it
    let id = "";
    act(() => {
      id = voice.candidateStarts();
    });
    await waitFor(() => expect(voice.session.endTurn).toHaveBeenCalledTimes(2)); // that turn is ended too
    act(() => voice.transcribed(id, "My only answer."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(savedCandidate(api, "My only answer.")).toBeGreaterThanOrEqual(0);
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My only answer." });
  });

  it("leaving the page before the final save fails doesn't wait on Try again or score", async () => {
    let fail!: () => void;
    const offline = new Promise<void>((_, reject) => (fail = () => reject(new Error("offline"))));
    offline.catch(() => {});
    const api = fakeInterviewApi();
    api.saveTurns = vi.fn(async () => {
      await offline;
    });
    const { voice, unmount } = await connected({ api });
    act(() => voice.candidateSays("My answer."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalled());
    unmount();
    await act(async () => fail());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const tries = vi.mocked(api.saveTurns).mock.calls.length;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(vi.mocked(api.saveTurns).mock.calls.length).toBe(tries); // no retry loop once gone
    expect(api.complete).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("End saves the last answers while the line is still open (muted), then closes and scores", async () => {
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    let finishSave = () => {};
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (turns.some((t) => t.content === "My last words.")) await new Promise<void>((r) => (finishSave = r));
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("My last words."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        expect.arrayContaining([expect.objectContaining({ content: "My last words." })]),
        expect.objectContaining({ signal: expect.any(AbortSignal), batchId: expect.any(String) }),
      ),
    );
    expect(voice.session.mute).toHaveBeenLastCalledWith(true);
    expect(voice.session.close).not.toHaveBeenCalled(); // the save is still in flight
    expect(api.complete).not.toHaveBeenCalled();

    act(() => finishSave());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = savedCandidate(api, "My last words.");
    const order = (fn: unknown, i = 0) => vi.mocked(fn as () => void).mock.invocationCallOrder[i];
    expect(order(voice.session.close)).toBeGreaterThan(order(api.saveTurns, saved));
    expect(order(api.complete)).toBeGreaterThan(order(voice.session.close));
  });

  it("End stops waiting for a transcript that failed", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    act(() => voice.transcriptionFails(id));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview")); // nothing was said
    expect(api.complete).not.toHaveBeenCalled();
  });

  it("files a turn under the question on screen when the candidate started talking, even after a jump", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts(); // talking about question 1
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jumps before the turn is committed
    act(() => voice.candidateStops(id)); // the history item first appears on question 2
    act(() => voice.transcribed(id, "Still about question one."));

    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        expect.arrayContaining([turn("candidate", "Still about question one.", "q1")]),
        expect.objectContaining({ signal: expect.any(AbortSignal), batchId: expect.any(String) }),
      ),
    );
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("a drop hands the current answer to the read-aloud call", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Half an answer about leadership."));
    act(() => voice.events.disconnected?.());

    await carryOn(/connection dropped\./);
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("Half an answer about leadership.");
    await waitFor(() => expect(savedCandidate(api, "Half an answer about leadership.")).toBeGreaterThanOrEqual(0));
  });

  it("a connection that drops while still coming up, after speech flowed, hands the answer over", async () => {
    const voice = new FakeVoice();
    let open!: () => void;
    voice.connectWaitsFor = new Promise<void>((r) => (open = r));
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
    act(() => voice.candidateSays("Spoken while the call came up.")); // the audio is up first
    voice.connectError = new Error("The voice connection dropped while connecting"); // the connect fails
    await act(async () => open());
    await carryOn();
    expect(screen.queryByRole("button", { name: /Mute/ })).not.toBeInTheDocument(); // never live
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("Spoken while the call came up.");
    await waitFor(() => expect(savedCandidate(api, "Spoken while the call came up.")).toBeGreaterThanOrEqual(0));
  });

  it("a reply begun before the opening message reached the server can't move the screen", async () => {
    const voice = new FakeVoice();
    let open!: () => void;
    voice.connectWaitsFor = new Promise<void>((r) => (open = r));
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
    // The audio is up first: the candidate answers, the server replies and calls a tool.
    act(() => voice.candidateSays("An answer while it came up."));
    act(() => voice.responds("resp_early"));
    act(() => voice.agentSays("Good. On to the next one.", "resp_early"));
    let result: unknown;
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_early" });
    });
    expect(result).toEqual(toolResults.stale(0, CALL_QUESTIONS[0], 3));
    await act(async () => open());
    await waitFor(() => expect(voice.session.say).toHaveBeenCalled());
    expect(lastSaid(voice)).toMatch(/connected and ready/); // the interviewer is told: question 1
    expect(progress()).toHaveTextContent("Question 1 of 3");
    // Begun after the opening message reached the server: its tools work.
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered");
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
    await waitFor(() => expect(savedCandidate(api, "An answer while it came up.")).toBeGreaterThanOrEqual(0));
  });

  it("a typed answer's reply that begins after a jump's message is confirmed answers the question it was typed on", async () => {
    const { api, voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Typed on question 1.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    const stamp = voice.session.sendText.mock.lastCall?.[2];
    const said = voice.said;
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2; the server confirms the jump
    expect(progress()).toHaveTextContent("Question 2 of 3");
    // Only now does the typed answer's reply begin: asked for before the jump was said.
    act(() => voice.respondsToApp("resp_typed", said, stamp));
    act(() => voice.agentSays("Nice, that's right for the first one.", "resp_typed"));
    let result: unknown;
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_typed" });
    });
    expect(result).toEqual(toolResults.stale(1, CALL_QUESTIONS[1], 3)); // question 2 stays on screen
    expect(progress()).toHaveTextContent("Question 2 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(saved.find((t) => t.content === "Nice, that's right for the first one.")?.question_id).toBe("q1");
  });

  it("one reply owed for a typed answer on question 1 and a jump to question 2 can't move the screen", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "Typed on question 1.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
    expect(progress()).toHaveTextContent("Question 2 of 3");
    const stamp = voice.session.say.mock.lastCall?.[2];
    // Both were asked for behind a reply under way: one reply, stamped for question 2, answers both.
    act(() => voice.respondsToApp("resp_both", voice.said, stamp, true));
    act(() => voice.agentSays("Right for the first one. Next.", "resp_both"));
    let result: unknown;
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_both" });
    });
    expect(result).toEqual(toolResults.stale(1, CALL_QUESTIONS[1], 3)); // it may answer question 1's typed answer
    expect(progress()).toHaveTextContent("Question 2 of 3");
    // The same reply, for question 2's jump alone, moves it.
    act(() => voice.respondsToApp("resp_jump", voice.said, stamp));
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_jump" });
    });
    expect(progress()).toHaveTextContent("Question 3 of 3");
  });

  it("a transcript that completes blank after words were heard keeps those words: End scores them", async () => {
    const { api, voice } = await connected();
    const turn = voice.candidateStarts();
    act(() => voice.heard(turn, "The answer is four"));
    act(() => voice.transcribed(turn, "")); // the final transcript came back empty
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "The answer is four" });
  });

  it("a transcript that completes blank after words were heard keeps those words through a drop", async () => {
    const { voice } = await connected();
    const turn = voice.candidateStarts();
    act(() => voice.heard(turn, "The answer is four"));
    act(() => voice.transcribed(turn, ""));
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("The answer is four");
  });

  it("speech transcribed before the connection is reported up counts for question 1, through a drop and a reload", async () => {
    const voice = new FakeVoice();
    voice.whileConnecting = () => voice.candidateSays("An early answer."); // the audio is up first
    const { api } = await connected({ voice });
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("An early answer.");
    await waitFor(() => expect(savedCandidate(api, "An early answer.")).toBeGreaterThanOrEqual(0));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "An early answer." }); // as a reload reads it
  });

  it("an answer edited after a drop is saved as a new attempt that replaces the voice answer", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Spoken answer."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    const box = screen.getByRole("textbox", { name: "Your answer" });
    await userEvent.clear(box);
    await userEvent.type(box, "Edited answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(savedCandidate(api, "Edited answer.")).toBeGreaterThanOrEqual(0));
    const turns = await api.turns("s1");
    const spoken = turns.find((t) => t.content === "Spoken answer.")!;
    const edited = turns.find((t) => t.content === "Edited answer.")!;
    expect(edited.attempt_id).toEqual(expect.any(String));
    expect(edited.attempt_id).not.toBe(spoken.attempt_id); // a new attempt: it replaces the spoken one
    expect(turns[turns.indexOf(edited) - 1]).toMatchObject({
      speaker: "interviewer",
      question_id: "q1",
      attempt_id: edited.attempt_id,
    });
    expect(answersFromTurns(turns, CALL_QUESTIONS)).toEqual({ q1: "Edited answer." });
  });

  it("after a drop, scoring waits for the voice call's saves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r)); // the network holds every save
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await gate;
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled();
    act(() => release());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("after a drop, leaving the page while End waits for the voice call's saves doesn't score the interview", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r)); // the network holds every save
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await gate;
      return save(id, turns, options);
    });
    const { voice, unmount } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    unmount();
    await act(async () => release());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.complete).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    // The save still went through.
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("after a drop, leaving the page while End offers Try again releases the wait without scoring", async () => {
    const api = fakeInterviewApi();
    api.saveTurns = vi.fn(async () => {
      throw new Error("offline");
    });
    const { voice, unmount } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await screen.findByRole("button", { name: "Try again" });
    const tries = vi.mocked(api.saveTurns).mock.calls.length;
    unmount();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.complete).not.toHaveBeenCalled();
    expect(vi.mocked(api.saveTurns).mock.calls.length).toBe(tries); // no retry loop once gone
  });

  it("after a drop, End cut short by hiding the screen while the voice call's saves are in flight resumes when it is shown again", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r)); // the network holds every save
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await gate;
      return save(id, turns, options);
    });
    const { voice, speaker, hide, show } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    await waitFor(() => expect(speaker.play).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    hide();
    await act(async () => release()); // the saves land while the screen is away
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.complete).not.toHaveBeenCalled(); // nothing is scored from a hidden screen
    const reads = vi.mocked(speaker.play).mock.calls.length;
    show();
    await waitFor(() => expect(api.complete).toHaveBeenCalledTimes(1));
    expect(vi.mocked(speaker.play).mock.calls.length).toBe(reads); // ending, not reading a question again
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("after a drop, End's Try again still works once the screen is hidden at it and shown again", async () => {
    let online = false;
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (!online) throw new Error("offline");
      return save(id, turns, options);
    });
    const { voice, hide, show } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await screen.findByRole("button", { name: "Try again" });
    hide();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    show();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    online = true;
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("hiding the call keeps what was heard of a turn whose transcript never comes, and saves it with its question", async () => {
    const { api, voice, hide, show } = await connected();
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // on question 1
    });
    act(() => voice.heard(turn, "Half a thought"));
    hide(); // the connection closes: the transcript never arrives
    await waitFor(async () =>
      expect((await api.turns("s1")).find((t) => t.content === "Half a thought")?.question_id).toBe("q1"),
    );
    show(); // a new connection
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(voice.session.say).toHaveBeenCalledTimes(2));
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
    act(() => voice.candidateSays("Two."));
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1: nothing held
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("Two."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(saved.filter((t) => t.content === "Half a thought")).toHaveLength(1); // once
  });

  it.each(["interviewer", "candidate"] as const)(
    "a connection retired while the %s is speaking shows no one speaking on the one that replaces it",
    async (who) => {
      const { voice, hide, show } = await connected();
      act(() => {
        if (who === "interviewer") voice.agentSays("Let me rephrase that.");
        else void voice.candidateStarts();
      });
      expect(screen.getByRole("region", { name: "Mock interview" })).toHaveAttribute(
        "data-state",
        who === "interviewer" ? "speaking" : "listening",
      );
      hide();
      show(); // a new connection: nobody has said anything on it yet
      await waitFor(() => expect(voice.session.say).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("region", { name: "Mock interview" })).toHaveAttribute("data-state", "idle");
      expect(screen.queryByText(/Interviewer speaking/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Listening/)).not.toBeInTheDocument();
    },
  );

  it("a connection let go when the call was hidden can't touch the call that replaces it", async () => {
    const { voice, hide, show } = await connected();
    const old = { handlers: voice.handlers, events: voice.events };
    act(() => old.events.responseStarted?.("resp_old")); // a reply under way on the old connection
    hide();
    show(); // a new connection
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(voice.session.say).toHaveBeenCalledTimes(2));
    const closes = voice.session.close.mock.calls.length;

    // The old connection's queued tool call and late errors arrive now.
    let result = "";
    await act(async () => {
      result = await old.handlers.nextQuestion("answered", { responseId: "resp_old" });
    });
    expect(result).toBe(toolResults.over());
    await act(async () => {
      result = await old.handlers.endInterview({ responseId: "resp_old" });
    });
    act(() => {
      old.events.error?.({ code: "session_expired", message: "Too long", fatal: true });
      old.events.disconnected?.();
      old.events.candidateSpeaking?.(true);
    });

    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();
    expect(stopped()).not.toBeInTheDocument();
    expect(screen.queryByText(/Listening/)).not.toBeInTheDocument();
    expect(voice.session.close).toHaveBeenCalledTimes(closes); // the new connection stays up
    // The new connection's own tools still work.
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("shown again, the call's controls wait for the new connection", async () => {
    const { voice, hide, show } = await connected();
    let up!: () => void;
    voice.connectWaitsFor = new Promise<void>((resolve) => (up = resolve));
    hide();
    show(); // a new connection, still being negotiated
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/Connecting to your interviewer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Skip/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Ask again/ })).toBeDisabled();
    const says = voice.session.say.mock.calls.length;
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // a jump: nothing to tell it to yet
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(voice.session.say).toHaveBeenCalledTimes(says);

    await act(async () => up());
    await waitFor(() => expect(screen.getByRole("button", { name: /Skip/ })).toBeEnabled());
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("after a drop, a save that keeps failing holds scoring until a retry saves everything", async () => {
    let online = false;
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (!online) throw new Error("offline");
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(await screen.findByText(/couldn't be saved, so the interview can't be scored yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" })); // still offline
    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(api.complete).not.toHaveBeenCalled();

    online = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("ending the voice call waits for its answers to be saved before scoring", async () => {
    let online = false;
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (!online) throw new Error("offline");
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("My answer."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(await screen.findByText(/couldn't be saved, so the interview can't be scored yet/)).toBeInTheDocument();
    expect(api.complete).not.toHaveBeenCalled();

    online = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My answer." });
  });

  it("a save that never answers is abandoned after its deadline, so ending offers Try again and the retry saves once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let hang = true;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (hang) return new Promise<void>(() => {}); // never settles, never lands
        return save(id, turns, options);
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("My answer."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      // Each attempt gives up at its deadline; the drain, the final save and its retry take several.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(12 * SAVE_TIMEOUT_MS);
      });
      expect(await screen.findByText(/couldn't be saved, so the interview can't be scored yet/)).toBeInTheDocument();
      expect(api.complete).not.toHaveBeenCalled();

      hang = false;
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
      const saved = await api.turns("s1");
      expect(saved.filter((t) => t.content === "My answer.")).toHaveLength(1);
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "My answer." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a timed-out save that commits after its retry, with a newer attempt queued behind it, is stored once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let commitLate = () => {};
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) {
          // The first request stalls past its deadline, then commits after all (after the retry).
          commitLate = () => void save(id, turns, options);
          return new Promise<void>(() => {});
        }
        return save(id, turns, options);
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("First answer."));
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // leaves question 1: its save stalls
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1: a newer attempt
      act(() => voice.candidateSays("Newer answer."));
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // leaves it: the retry goes first, then the newer attempt
      await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("Newer answer."));
      const retried = vi.mocked(api.saveTurns).mock.calls;
      expect(retried[1][2]?.batchId).toBe(retried[0][2]?.batchId); // sent again, as it was
      expect(retried[1][1]).toEqual(retried[0][1]);

      commitLate(); // the stalled first request lands now
      await Promise.resolve();
      const saved = await api.turns("s1");
      expect(saved.filter((t) => t.content === "First answer.")).toHaveLength(1);
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Newer answer." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save that landed but never answered is sent again under its id, and stored once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let lost = true;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        await save(id, turns, options); // it lands
        if (lost) return new Promise<void>(() => {}); // but the answer never comes
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("My answer."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      lost = false;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3 * SAVE_TIMEOUT_MS);
      });
      await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
      const saved = await api.turns("s1");
      expect(saved.filter((t) => t.content === "My answer.")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("after a drop whose saves failed, an edited answer waits for them, so a reload keeps the edit", async () => {
    let online = false;
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (!online) throw new Error("offline");
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Old spoken answer."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    const box = await screen.findByRole("textbox", { name: "Your answer" });
    await userEvent.clear(box);
    await userEvent.type(box, "Edited answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled(); // the edit didn't go ahead of the voice call's lines

    online = true;
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await userEvent.click(await screen.findByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(saved.filter((t) => t.question_id === "q1").map((t) => t.content)).toEqual([
      CALL_QUESTIONS[0].prompt,
      "Old spoken answer.",
      CALL_QUESTIONS[0].prompt,
      "Edited answer.",
    ]);
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Edited answer." });
  });

  it("after a drop, an edited answer is saved only once the voice call's saves are in", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    let n = 0;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (++n === 1) await gate; // the voice call's save is held
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Half an answer."));
    act(() => voice.events.disconnected?.());
    await carryOn();

    // The candidate edits the carried-over answer and submits it while the voice save is held.
    const box = screen.getByRole("textbox", { name: "Your answer" });
    await userEvent.clear(box);
    await userEvent.type(box, "The full, edited answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await new Promise((r) => setTimeout(r, 20));
    expect(api.saveTurns).toHaveBeenCalledTimes(1); // still waiting behind the voice save

    act(() => release());
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(2));
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "The full, edited answer." }),
    );
  });

  it("after a drop, End freezes the answers: nothing can be edited, submitted or moved while it waits for the voice saves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await gate; // the voice call's saves are held
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Half an answer."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));

    // Every control that could change an answer waits, and forcing one through does nothing.
    const box = screen.getByRole("textbox", { name: "Your answer" });
    expect(box).toBeDisabled();
    const submit = screen.getByRole("button", { name: /Submit answer/ });
    expect(submit).toBeDisabled();
    expect(screen.getByRole("button", { name: /Skip/ })).toBeDisabled();
    within(rail())
      .getAllByRole("button")
      .slice(1) // every question but the one on screen
      .forEach((b) => expect(b).toHaveAttribute("aria-disabled", "true"));
    fireEvent.change(box, { target: { value: "An edit made while ending." } });
    fireEvent.click(submit);
    fireEvent.click(within(rail()).getAllByRole("button")[1]);

    act(() => release());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns.map((t) => t.content));
    expect(saved).not.toContain("An edit made while ending.");
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Half an answer." });
  });

  it("after a drop, the question list waits while a submitted answer waits for the voice call's saves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    let n = 0;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (++n === 1) await gate; // the voice call's save is held
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("Half an answer."));
    act(() => voice.events.disconnected?.());
    await carryOn();

    const box = screen.getByRole("textbox", { name: "Your answer" });
    await userEvent.clear(box);
    await userEvent.type(box, "My answer to one.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    // A jump while it waits doesn't move the screen out from under the submission.
    const third = within(rail()).getAllByRole("button")[2];
    expect(third).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(third);
    expect(progress()).toHaveTextContent("Question 1 of 3");

    act(() => release());
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3")); // the submission moves on
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("");
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My answer to one." });
    expect(within(rail()).getAllByRole("button")[2]).not.toHaveAttribute("aria-disabled");
  });

  it("an answer transcribed after the candidate jumped away still reaches scoring after a drop", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
      voice.candidateStops(id); // said under question 1, transcript still pending
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.transcribed(id, "My answer to the first one."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(progress()).toHaveTextContent("Question 2 of 3");

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled(); // not the no-answers path
  });

  it("a goodbye the candidate interrupts doesn't end the call until a goodbye plays out", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd like to stop here."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    act(() => voice.responds("resp_bye"));
    act(() => voice.agentSays("Thanks for your time, good luck."));
    act(() => {
      voice.agentInterrupted(); // the transcript is in, but the audio was cut off
      voice.audioDone("resp_bye"); // even if the buffer then reports stopped
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(voice.session.close).not.toHaveBeenCalled();

    act(() => voice.agentReplies("resp_bye_2", "Sorry, go ahead. Thanks again, goodbye."));
    await waitFor(() => expect(voice.session.close).toHaveBeenCalled());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("an acknowledgment from the reply that called the tool doesn't count as the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd like to stop here."));
    act(() => voice.responds("resp_ack")); // this reply speaks and calls end_interview
    await act(async () => {
      await voice.handlers.endInterview({ responseId: "resp_ack" });
    });
    // Its spoken part finishes after the tool ran.
    act(() => {
      voice.agentSays("Sure, let me wrap up.");
      voice.agentStops();
      voice.audioDone("resp_ack");
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(voice.session.close).not.toHaveBeenCalled();

    act(() => voice.agentReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(voice.session.close).toHaveBeenCalled());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("ending right after a drop scores the answer spoken on the current question", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My only answer, about leadership."));
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("My only answer, about leadership.");

    await userEvent.click(screen.getByRole("button", { name: /End interview/ })); // without submitting
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("after a drop on an unanswered revisit, ending still scores the earlier answer", async () => {
    const { api, voice } = await connected();
    let first = "";
    act(() => {
      first = voice.candidateStarts(); // spoken, not transcribed yet
    });
    await act(async () => {
      await voice.handlers.nextQuestion("skipped"); // skipped before its transcript arrived
    });
    act(() => voice.transcribed(first, "First try.")); // lands after the skip: saved with the first attempt
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1, says nothing
    act(() => voice.events.disconnected?.());
    await carryOn();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalledWith("/interview");
    const saved = await api.turns("s1");
    expect(saved.filter((t) => t.speaker === "candidate").map((t) => t.content)).toEqual(["First try."]);
  });

  it("a drop on a revisit of an answered question with nothing said yet hands over its earlier answer, as a reload reads it", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1, says nothing
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img")).toHaveAccessibleName("Answered");
    // The editor holds the answer that stands, to edit.
    const box = screen.getByRole("textbox", { name: "Your answer" });
    expect(box).toHaveValue("Answer one.");
    await waitFor(() => expect(savedCandidate(api, "Answer one.")).toBeGreaterThanOrEqual(0));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." }); // what a reload restores
    await userEvent.type(box, " With a correction.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one. With a correction." }),
    );
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1")); // something was said: still scored
  });

  it("ending right after a drop saves and scores speech that was still being transcribed", async () => {
    const { api, voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "I would hedge with"); // an interim delta, never a final transcript
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("I would hedge with");

    await userEvent.click(screen.getByRole("button", { name: /End interview/ })); // without submitting
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled();
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "I would hedge with" });
  });

  it("ending after a drop doesn't save unsent typed text as an answer", async () => {
    const { api, voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "I would hedge with");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    const box = await screen.findByRole("textbox", { name: "Your answer" });
    await userEvent.type(box, " options, typed but not sent");

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "I would hedge with" });
  });

  it("leaving the page during the goodbye doesn't end or score the interview later", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api, voice, unmount } = await connected();
      act(() => voice.candidateSays("My answer."));
      await act(async () => {
        await voice.handlers.endInterview();
      });
      expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000); // past the goodbye's fallback timer
      });
      expect(api.complete).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaving the page while the final save is pending doesn't score the interview", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await gate;
      return save(id, turns, options);
    });
    const { voice, unmount } = await connected({ api });
    act(() => voice.candidateSays("My answer."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalled());
    unmount();
    await act(async () => release());
    await waitFor(() => expect((api.saveTurns as ReturnType<typeof vi.fn>).mock.results.length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.complete).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    // What was said is still saved.
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My answer." });
  });

  it("a transcript that lands after the save timeout for a question already left is saved then", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api, voice } = await connected();
      let id = "";
      act(() => {
        id = voice.candidateStarts(); // not transcribed yet
      });
      await act(async () => {
        await voice.handlers.nextQuestion("answered");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000); // the departed question's save gives up waiting
      });
      expect(savedCandidate(api, "Words that arrive late.")).toBe(-1);

      act(() => voice.transcribed(id, "Words that arrive late."));
      await waitFor(() => expect(savedCandidate(api, "Words that arrive late.")).toBeGreaterThan(-1));
      expect(api.complete).not.toHaveBeenCalled(); // without ending
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Words that arrive late." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("a drop during the goodbye scores the interview instead of reopening it", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    act(() => voice.events.disconnected?.());

    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(stopped()).not.toBeInTheDocument();
  });

  it("End while the connection is still opening but already carrying speech waits for its transcript", async () => {
    const voice = new FakeVoice();
    voice.connectWaitsFor = new Promise<void>(() => {}); // connect() never resolves
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // the audio already flows
      voice.heard(turn, "My last");
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(voice.session.mute).toHaveBeenCalledWith(true);
    expect(voice.session.endTurn).toHaveBeenCalled(); // committed, so it is transcribed
    expect(voice.session.close).not.toHaveBeenCalled(); // the line stays open for it
    act(() => voice.transcribed(turn, "My last words."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My last words." });
  });

  it("End after the answer is applied, before any speech is reported, waits for the line and its transcript", async () => {
    let open!: () => void;
    const voice = new FakeVoice();
    voice.connectWaitsFor = new Promise<void>((r) => (open = r));
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
    act(() => voice.events.answerApplied?.(performance.now())); // the microphone's audio can flow
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(voice.session.mute).toHaveBeenCalledWith(true);
    expect(voice.session.close).not.toHaveBeenCalled(); // the line stays open for what was said
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // the server reports it only now
      voice.heard(turn, "Said before End");
    });
    await act(async () => open());
    await waitFor(() => expect(voice.session.endTurn).toHaveBeenCalled()); // committed, so it is transcribed
    act(() => voice.transcribed(turn, "Said before End."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(voice.session.close).toHaveBeenCalled();
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Said before End." });
  });

  it("a connection that opens while End drains it is left to End, which waits for the last transcript", async () => {
    let open!: () => void;
    const voice = new FakeVoice();
    voice.connectWaitsFor = new Promise<void>((r) => (open = r));
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // the audio already flows
      voice.heard(turn, "My last");
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(voice.session.endTurn).toHaveBeenCalled();
    await act(async () => open()); // connecting finishes during the drain
    expect(voice.session.close).not.toHaveBeenCalled(); // End still owns the line
    act(() => voice.transcribed(turn, "My last words."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(voice.session.close).toHaveBeenCalled();
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "My last words." });
  });

  it("End works while connecting, and a connection that opens afterwards is closed", async () => {
    let open!: () => void;
    const voice = new FakeVoice();
    voice.connectWaitsFor = new Promise<void>((r) => (open = r));
    const { api } = await renderVoiceCall({ voice });
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());

    const end = screen.getByRole("button", { name: /End interview/ });
    expect(end).toBeEnabled();
    await userEvent.click(end);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview"));
    expect(voice.session.endTurn).not.toHaveBeenCalled();

    const closes = voice.session.close.mock.calls.length;
    await act(async () => open());
    expect(voice.session.close.mock.calls.length).toBeGreaterThan(closes);
    expect(voice.session.say).not.toHaveBeenCalled();
    expect(api.complete).not.toHaveBeenCalled();
  });

  /** What is on the board, as read out: "Hint 1: …", "Key point 1: …". */
  const board = () => {
    const items = screen.getByRole("region", { name: "Board" }).querySelectorAll(".board__item p");
    return [...items].map((p) => p.textContent);
  };
  const explains = (voice: FakeVoice) => act(async () => void (await voice.handlers.explainingAnswer()));
  const shows = async (voice: FakeVoice, kind: "hint" | "point", text: string, call?: ToolCall) => {
    let result = "";
    await act(async () => {
      result = await voice.handlers.showPoint(kind, text, call);
    });
    return result;
  };

  it("puts each hint and key point on the board as the interviewer gives it, the latest highlighted", async () => {
    const { voice } = await connected();
    fireEvent.click(within(rail()).getAllByRole("button")[1]);
    expect(board()).toEqual([]);
    expect(await shows(voice, "hint", "Think of a tree")).toBe(toolResults.shown());
    await explains(voice);
    await shows(voice, "point", "Condition on the first flip");
    await shows(voice, "point", "  Solve\nfor the mean ");
    expect(board()).toEqual([
      "Hint 1: Think of a tree",
      "Key point 1: Condition on the first flip",
      "Key point 2: Solve for the mean",
    ]);
    const latest = document.querySelectorAll(".board__item.is-latest");
    expect([...latest].map((li) => li.textContent)).toEqual([expect.stringContaining("Solve for the mean")]);
    expect(await shows(voice, "point", "Solve for the mean")).toBe(toolResults.shown()); // up already: once is enough
    expect(board()).toHaveLength(3);
  });

  it("keeps each question's points for when the candidate comes back to it", async () => {
    const { api, voice } = await connected();
    await shows(voice, "hint", "Lead with your role");
    await act(async () => void (await voice.handlers.nextQuestion("answered")));
    expect(board()).toEqual([]);
    await shows(voice, "hint", "Name the model");
    fireEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
    await waitFor(async () =>
      expect((await api.turns("s1")).filter((t) => t.kind === "hint")).toMatchObject([
        { speaker: "interviewer", content: "Lead with your role", question_id: "q1", attempt_id: expect.any(String) },
        { speaker: "interviewer", content: "Name the model", question_id: "q2", attempt_id: expect.any(String) },
      ]),
    );
  });

  const goes = async (voice: FakeVoice, number: number, call?: ToolCall) => {
    let result = "";
    await act(async () => {
      result = await voice.handlers.goToQuestion(number, call);
    });
    return result;
  };

  it("asking to go to another question is no answer: the one given on an earlier visit stays", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => void (await voice.handlers.nextQuestion("answered", { onlyAsked: false })));
    act(() => voice.candidateSays("Go back."));
    await goes(voice, 1, { onlyAsked: true });
    act(() => voice.candidateSays("Please jump straight to question 2."));
    // Nothing was said on question 2 but "go back": it isn't answered.
    expect(await goes(voice, 2, { onlyAsked: true })).not.toContain("answered already");
    act(() => voice.candidateSays("I'd take the other one. Go back to question 1."));
    await goes(voice, 1, { onlyAsked: false });
    act(() => voice.candidateSays("Right, next."));
    await act(async () => void (await voice.handlers.nextQuestion("answered", { onlyAsked: true })));
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
        q1: "Answer one.",
        q2: "I'd take the other one. Go back to question 1.",
      }),
    );
  });

  it("leaves out only the turn that asked to move, though its transcript comes after the move", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    let asked = "";
    act(() => {
      asked = voice.candidateStarts();
      voice.candidateStops(asked);
    });
    await goes(voice, 2, { onlyAsked: true });
    act(() => voice.transcribed(asked, "Go to question two."));
    act(() => voice.candidateSays("Answer two."));
    await goes(voice, 3, { onlyAsked: false });
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one.", q2: "Answer two." }),
    );
    expect((await api.turns("s1")).map((t) => t.content)).not.toContain("Go to question two.");
  });

  it.each([
    ["Please jump straight to question 2.", "before", "I'd use the mean."],
    ["Please jump straight to question 2.", "after", "I'd use the mean."],
    ["I'd use the median.", "before", "I'd use the median."],
    ["I'd use the median.", "after", "I'd use the median."],
    ["I'd go back to the first one.", "before", "I'd go back to the first one."],
    ["I'd go back to the first one.", "after", "I'd go back to the first one."],
    ["I'd take the other one. Go to question 2.", "before", "I'd take the other one. Go to question 2."],
    ["I'd take the other one. Go to question 2.", "after", "I'd take the other one. Go to question 2."],
    ["I'd skip it.", "before", "I'd skip it."],
    ["I'd skip it.", "after", "I'd skip it."],
    ["I'd take the next one.", "before", "I'd take the next one."],
    ["I'd take the next one.", "after", "I'd take the next one."],
  ])("clicking the list before the reply to %j (its words in %s the click) leaves %j", async (words, when, answer) => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd use the mean."));
    await act(async () => void (await voice.handlers.nextQuestion("answered")));
    await goes(voice, 1);
    let said = "";
    act(() => {
      said = voice.candidateStarts();
      voice.candidateStops(said);
      voice.responds("resp_cut");
    });
    if (when === "before") act(() => voice.transcribed(said, words));
    fireEvent.click(within(rail()).getAllByRole("button")[1]);
    if (when === "after") act(() => voice.transcribed(said, words));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: answer });
  });

  it.each([
    ["Go to question 2.", "before", "spoken", "Answer one."],
    ["Go to question 2.", "after", "spoken", "Answer one."],
    ["Go to question 2.", "before", "a click", "Answer one."],
    ["Go to question 2.", "after", "a click", "Answer one."],
    ["I'd take the other one. Go to question 2.", "before", "spoken", "I'd take the other one. Go to question 2."],
  ])("%j, its words in %s a correction that is %s, leaves %j", async (words, when, correction, answer) => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => void (await voice.handlers.nextQuestion("answered")));
    await goes(voice, 1);
    let first = "";
    act(() => {
      first = voice.candidateStarts();
      voice.candidateStops(first);
      voice.responds("resp_cut");
    });
    if (when === "before") act(() => voice.transcribed(first, words));
    let second = "";
    act(() => void (second = voice.candidateStarts()));
    // Clicked while still speaking, or left to the interviewer.
    if (correction === "a click") fireEvent.click(within(rail()).getAllByRole("button")[2]);
    act(() => {
      voice.candidateStops(second);
      voice.transcribed(second, "Actually, go to question 3.");
    });
    if (when === "after") act(() => voice.transcribed(first, words));
    if (correction === "spoken") await goes(voice, 3, { onlyAsked: true });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: answer });
  });

  it.each([1, 9])("asking for question %s, which changes nothing, leaves the earlier answer as it was", async (n) => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => void (await voice.handlers.nextQuestion("answered")));
    await goes(voice, 1);
    act(() => voice.candidateSays(`Could you put question ${n} up?`));
    act(() => voice.responds("resp_no"));
    expect(await goes(voice, n, { responseId: "resp_no", onlyAsked: true })).toMatch(/^Nothing changed/);
    act(() => voice.audioDone("resp_no"));
    fireEvent.click(within(rail()).getAllByRole("button")[1]);
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
  });

  it("goes back, or to a question by its number, when asked by voice, and answers and points stay", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await shows(voice, "hint", "Lead with your role");
    await act(async () => void (await voice.handlers.nextQuestion("answered")));
    const third = await goes(voice, 3);
    expect(third).toMatch(/^Now on question 3 of 3[^.]*\. Read it as written: /i);
    expect(third).toContain(CALL_QUESTIONS[2].prompt);
    expect(progress()).toHaveTextContent("Question 3 of 3");
    const first = await goes(voice, 1);
    expect(first).toMatch(/^Now on question 1 of 3, which they have answered already/i);
    expect(first).toContain(CALL_QUESTIONS[0].prompt);
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
    await waitFor(async () =>
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Answer one." }),
    );
    fireEvent.click(within(rail()).getAllByRole("button")[1]); // the list still works
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it.each([0, 4, -1])(
    "changes nothing for question %s, which isn't there, and has the interviewer say so",
    async (n) => {
      const { voice } = await connected();
      expect(await goes(voice, n)).toMatch(
        /^Nothing changed: there is no such question\..* questions 1 to 3\. Say so .* stay on question 1 of 3/i,
      );
      expect(progress()).toHaveTextContent("Question 1 of 3");
    },
  );

  it("stays when asked for the current question, or by a reply from before the screen moved", async () => {
    const { voice } = await connected();
    expect(await goes(voice, 1)).toMatch(/^Nothing changed: question 1 of 3 is the current one\. Say so/i);
    act(() => voice.responds("resp_old"));
    fireEvent.click(within(rail()).getAllByRole("button")[1]);
    expect(await goes(voice, 3, { responseId: "resp_old" })).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("has the points again after a reload, saved as soon as they are up", async () => {
    const { api, voice, unmount } = await connected();
    await explains(voice);
    await shows(voice, "point", "Action: what you did yourself");
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.kind)).toContain("point"));
    unmount(); // the question was never left
    await connected({ api, voice: new FakeVoice() });
    expect(board()).toEqual(["Key point 1: What you did yourself"]);
  });

  it("has a hint again after a reload while what the student said before it is still being transcribed", async () => {
    const { api, voice, unmount } = await connected();
    act(() => void voice.candidateStarts()); // no transcript ever comes
    await shows(voice, "hint", "Lead with your role");
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.kind)).toContain("hint"));
    unmount();
    await connected({ api, voice: new FakeVoice() });
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
  });

  it("saves a point again when its save fails", async () => {
    const { api, voice, unmount } = await connected();
    vi.mocked(api.saveTurns).mockRejectedValueOnce(new Error("offline"));
    await shows(voice, "hint", "Lead with your role");
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.kind)).toContain("hint"));
    unmount();
    await connected({ api, voice: new FakeVoice() });
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
  });

  it("puts up one point per reply: the next waits until the first was said", async () => {
    const { voice } = await connected();
    act(() => voice.responds("resp_two"));
    expect(await shows(voice, "hint", "Lead with your role", { responseId: "resp_two" })).toBe(toolResults.shown());
    expect(await shows(voice, "hint", "Name the result", { responseId: "resp_two" })).toBe(toolResults.onePoint());
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
    act(() => voice.responds("resp_next"));
    expect(await shows(voice, "hint", "Name the result", { responseId: "resp_next" })).toBe(toolResults.shown());
  });

  it("asks again for a behavioural question's point that names no part of the answer", async () => {
    const { voice } = await connected();
    await explains(voice);
    expect(await shows(voice, "point", "I split the work among three analysts")).toBe(toolResults.noStarPart());
    expect(await shows(voice, "point", "Action:   ")).toBe(toolResults.noStarPart());
    expect(board()).toEqual([]);
    expect(await shows(voice, "hint", "Pick a team project")).toBe(toolResults.shown()); // a hint belongs to none
    await shows(voice, "point", "Action: I split the work among three analysts");
    expect(screen.getByRole("heading", { name: /^Action/ }).closest("li")).toHaveTextContent("I split the work");
  });

  it("keeps the points through a new connection and in the read-aloud call", async () => {
    const { voice } = await connected();
    await shows(voice, "hint", "Lead with your role");
    act(() => voice.events.disconnected?.());
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(board()).toEqual(["Hint 1: Lead with your role"]));
    await waitFor(() => expect(voice.session.connect).toHaveBeenCalledTimes(2));
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(board()).toEqual(["Hint 1: Lead with your role"]);
  });

  it("Show hint asks the interviewer, whose hint goes on the board: there is no other hint", async () => {
    const { api, voice } = await connected();
    const said = voice.session.say.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Show hint" }));
    expect(voice.session.interrupt).toHaveBeenCalled();
    expect(voice.session.say.mock.calls.slice(said).map(([message]) => message)).toEqual([appMessages.hint(0, 3)]);
    act(() => voice.respondsToApp("resp_hint", voice.said, voice.session.say.mock.lastCall?.[2]));
    await shows(voice, "hint", "Start from the result", { responseId: "resp_hint" });
    expect(board()).toEqual(["Hint 1: Start from the result"]);
    expect(api.hint).not.toHaveBeenCalled();
  });

  it("puts up nothing from a reply the candidate has moved on from", async () => {
    const { voice } = await connected();
    act(() => voice.responds("resp_old"));
    fireEvent.click(within(rail()).getAllByRole("button")[1]);
    const result = await shows(voice, "hint", "For question 1", { responseId: "resp_old" });
    expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    expect(board()).toEqual([]);
  });

  it("puts up no key point before the explanation is recorded, and nothing that isn't one short bullet", async () => {
    const { voice } = await connected();
    expect(await shows(voice, "point", "The answer is six")).toBe(toolResults.notExplaining());
    expect(await shows(voice, "hint", " ")).toBe(toolResults.badPoint());
    expect(await shows(voice, "hint", "word ".repeat(100))).toBe(toolResults.badPoint());
    expect(board()).toEqual([]);
  });

  it("falls back if the connection never opens (an unanswered microphone prompt)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const voice = new FakeVoice();
      voice.connectWaitsFor = new Promise<void>(() => {});
      await renderVoiceCall({ voice });
      await waitFor(() => expect(voice.session.connect).toHaveBeenCalled());
      expect(screen.getByText(/Connecting to your interviewer/)).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      await carryOn(/took too long to connect\./);
      expect(voice.session.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the voice-agent interview: save order, drafts, stale tools, typing and errors", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    document.body.className = "";
  });

  /** Plays two attempts at question 1, the first one's save held (then released or failed). */
  async function twoAttempts(firstSave: "delayed" | "rejected") {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = fakeInterviewApi();
    const save = api.saveTurns;
    let n = 0;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      if (++n === 1) {
        await gate;
        if (firstSave === "rejected") throw new Error("offline");
      }
      return save(id, turns, options);
    });
    const { voice } = await connected({ api });
    act(() => voice.candidateSays("First try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered"); // saves question 1: held
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1: a fresh attempt
    act(() => voice.candidateSays("Second try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered"); // saves question 1 again
    });
    act(() => release());
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    return api;
  }

  it.each(["delayed", "rejected"] as const)(
    "a %s first save can't put an old attempt after a newer one: a reload restores the latest answer",
    async (firstSave) => {
      const api = await twoAttempts(firstSave);
      const saved = await api.turns("s1");
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Second try." });
      // Every line was saved once, in the order it was said.
      expect(saved.filter((t) => t.question_id === "q1").map((t) => t.content)).toEqual([
        CALL_QUESTIONS[0].prompt,
        "First try.",
        CALL_QUESTIONS[0].prompt,
        "Second try.",
      ]);
    },
  );

  it("a late transcript from an earlier attempt is saved before the newer attempt's lines", async () => {
    const { api, voice } = await connected();
    let late = "";
    act(() => {
      late = voice.candidateStarts(); // attempt 1, not transcribed yet
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    await userEvent.click(within(rail()).getAllByRole("button")[0]); // attempt 2
    act(() => voice.candidateSays("Second try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.transcribed(late, "Late words from the first try."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());

    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Second try." });
    expect(saved.filter((t) => t.question_id === "q1").map((t) => t.content)).toEqual([
      CALL_QUESTIONS[0].prompt,
      "Late words from the first try.",
      CALL_QUESTIONS[0].prompt,
      "Second try.",
    ]);
  });

  it("a drop before the transcript lands hands over what was heard so far", async () => {
    const { voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "Half a thought about");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("Half a thought about");
  });

  it("a draft stays with the question it was spoken under, even after a jump", async () => {
    const { voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
      voice.heard(id, "About question one");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    act(() => voice.heard(id, "About question one, still"));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    const second = within(rail()).getAllByRole("button")[1];
    expect(within(second).getByRole("img", { name: "Current question" })).toBeInTheDocument(); // not answered
  });

  it("typed text stays with its question, and a drop hands it over", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByLabelText("Type your answer"), "Typed, not sent");

    await userEvent.click(screen.getByRole("button", { name: /Skip/ }));
    expect(screen.getByLabelText("Type your answer")).toHaveValue("");
    expect(voice.session.sendText).not.toHaveBeenCalled();

    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(screen.getByLabelText("Type your answer")).toHaveValue("Typed, not sent");

    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("Typed, not sent");
  });

  it("a drop hands over what was typed on every question, each restored when the candidate goes back to it", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByLabelText("Type your answer"), "Typed on one");
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2, nothing typed there

    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(progress()).toHaveTextContent("Question 2 of 3");
    const box = () => screen.getByRole("textbox", { name: "Your answer" });
    expect(box()).toHaveValue("");
    await userEvent.type(box(), "Typed on two");

    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    await waitFor(() => expect(box()).toHaveValue("Typed on one"));
    await userEvent.click(within(rail()).getAllByRole("button")[1]);
    await waitFor(() => expect(box()).toHaveValue("Typed on two")); // kept on the read-aloud screen too
  });

  it("after a drop, Skip keeps the edits to a carried-over answer for the candidate's return", async () => {
    const { voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "Spoken before the drop");
    });
    act(() => voice.events.disconnected?.());
    await carryOn();
    const box = () => screen.getByRole("textbox", { name: "Your answer" });
    expect(box()).toHaveValue("Spoken before the drop");
    await userEvent.type(box(), ", and edited after");

    await userEvent.click(screen.getByRole("button", { name: /Skip/ }));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(box()).toHaveValue("");
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    await waitFor(() => expect(box()).toHaveValue("Spoken before the drop, and edited after"));
  });

  it("the agent's tools do nothing once the interview is ending", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ })); // draining
    let next = "";
    let end = "";
    await act(async () => {
      next = await voice.handlers.nextQuestion("answered");
      end = await voice.handlers.endInterview();
    });
    expect(next).toBe(toolResults.over());
    expect(end).toBe(toolResults.ended());
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(screen.getByText("Saving your answers…")).toBeInTheDocument();

    act(() => voice.transcribed(id, "Last words."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("ignores a tool call from a reply that began before the candidate moved on screen", async () => {
    const { voice } = await connected();
    act(() => voice.responds("resp_old"));
    await userEvent.click(within(rail()).getAllByRole("button")[2]); // jump to question 3

    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_old" });
    });
    expect(result).toMatch(
      /^Ignored: the candidate has since used the on-screen controls \(now on question 3 of 3\)\./,
    );
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await act(async () => {
      result = await voice.handlers.endInterview({ responseId: "resp_old" });
    });
    expect(result).toMatch(/^Ignored:/);
    expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();

    // A reply that began after the move is acted on.
    act(() => voice.responds("resp_new"));
    await act(async () => {
      result = await voice.handlers.nextQuestion("skipped", { responseId: "resp_new" });
    });
    expect(result).toBe(toolResults.over());
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
  });

  it("a reply to speech begun before a jump can't move the screen, even once the server has the jump, and its words stay with that visit", async () => {
    const { api, voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts(); // on question 1
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2, mid-sentence
    act(() => voice.responds("resp_jump")); // the reply to the jump message
    act(() => voice.confirmAppMessages()); // the server has the jump
    act(() => voice.transcribed(id, "So the answer is three point five.")); // the old turn ends
    act(() => voice.responds("resp_turn")); // the server's reply to that turn
    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_turn" });
    });
    expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    // Its spoken follow-up answers question 1, and is saved there.
    act(() => voice.agentSays("Why three point five?", "resp_turn"));

    // A reply to speech begun on question 2 is acted on.
    act(() => voice.candidateSays("My answer to two."));
    act(() => voice.responds("resp_two"));
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_two" });
    });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("Why three point five?"));
    const followUp = (await api.turns("s1")).find((t) => t.content === "Why three point five?");
    expect(followUp?.question_id).toBe(CALL_QUESTIONS[0].id);
  });

  it("a tool call from no response the call has seen begin leaves the screen as it is", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("My answer to one."));
    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_unknown" });
    });
    expect(result).toBe(toolResults.stale(0, CALL_QUESTIONS[0], 3));
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", {}); // no response named at all
    });
    expect(result).toBe(toolResults.stale(0, CALL_QUESTIONS[0], 3));
    await act(async () => {
      result = await voice.handlers.endInterview({ responseId: "resp_unknown" });
    });
    expect(result).toMatch(/^Ignored:/);
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();
  });

  it("a reply the app asked for after a jump doesn't take the speech before it: the server's reply to that speech is stale", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer to one.")); // ended on question 1; its reply not begun yet
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.respondsToApp("resp_jump")); // the reply the jump message asked for
    act(() => voice.agentSays("Let's look at question two.", "resp_jump"));
    act(() => voice.responds("resp_old")); // the server's own reply to the speech on question 1
    act(() => voice.agentSays("Good, that's right for one.", "resp_old"));

    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_old" });
    });
    expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    // The jump's own reply is the screen's: its tool acts.
    await act(async () => {
      result = await voice.handlers.nextQuestion("skipped", { responseId: "resp_jump" });
    });
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await waitFor(async () => {
      const saved = await api.turns("s1");
      expect(saved.find((t) => t.content === "Good, that's right for one.")?.question_id).toBe("q1");
      expect(saved.find((t) => t.content === "Let's look at question two.")?.question_id).toBe("q2");
    });
  });

  it("a reply the SDK continues with after a tool's result doesn't take the speech before a jump: the server's reply to it is stale", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("My answer to one.")); // ended on question 1; its reply not begun yet
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.continues("resp_tool")); // after an earlier tool call's result
    act(() => voice.responds("resp_old")); // the server's own reply to the speech on question 1

    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_old" });
    });
    expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("the SDK's reply after a tool's result answers the screen the result left: its tools are stale after a jump acknowledged before it begins", async () => {
    const { voice } = await connected();
    act(() => voice.responds("resp_q1"));
    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_q1" });
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
    // The candidate jumps back to question 1; the server acknowledges the jump
    // before the SDK's reply to the tool's result begins.
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(progress()).toHaveTextContent("Question 1 of 3");
    act(() => voice.continues("resp_cont"));

    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_cont" });
    });
    expect(result).toBe(toolResults.stale(0, CALL_QUESTIONS[0], 3));
    expect(progress()).toHaveTextContent("Question 1 of 3");
  });

  it("Ask again makes the interrupted reply's tool calls stale", async () => {
    const { voice } = await connected();
    act(() => voice.responds("resp_cut"));
    await userEvent.click(screen.getByRole("button", { name: /Ask again/ }));

    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_cut" });
    });
    expect(result).toBe(toolResults.stale(0, CALL_QUESTIONS[0], 3));
    expect(progress()).toHaveTextContent("Question 1 of 3");
    await act(async () => {
      result = await voice.handlers.endInterview({ responseId: "resp_cut" });
    });
    expect(result).toMatch(/^Ignored:/);
    expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();

    // The repeat is a reply of its own, begun after: its tools are acted on.
    act(() => voice.responds("resp_repeat"));
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_repeat" });
    });
    expect(progress()).toHaveTextContent("Question 2 of 3");
  });

  it("End saves a final transcript that lands during the last save before the line closes, not the caption before it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let held = false;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (!held) {
          held = true;
          await gate;
        }
        return save(id, turns, options);
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("First part."));
      let late = "";
      act(() => {
        late = voice.candidateStarts();
        voice.heard(late, "Second"); // a caption so far
      });
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      // The wait for the transcript times out; the last save before closing starts (held).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
      expect(voice.session.close).not.toHaveBeenCalled(); // the line is still open
      act(() => voice.transcribed(late, "Second part, in full."));
      await act(async () => release());
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = (await api.turns("s1")).filter((t) => t.speaker === "candidate").map((t) => t.content);
      expect(saved).toEqual(["First part.", "Second part, in full."]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("End keeps an answer's parts in order when the earlier part's transcript lands during the last save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let held = false;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (!held) {
          held = true;
          await gate;
        }
        return save(id, turns, options);
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("First part."));
      let earlier = "";
      act(() => {
        earlier = voice.candidateStarts();
        voice.heard(earlier, "Second");
      });
      act(() => voice.candidateSays("Third part.")); // said after, transcribed first
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000); // the wait for the transcript times out
      });
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
      act(() => voice.transcribed(earlier, "Second part."));
      await act(async () => release());
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = (await api.turns("s1")).filter((t) => t.speaker === "candidate").map((t) => t.content);
      expect(saved).toEqual(["First part.", "Second part.", "Third part."]);
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
        q1: "First part. Second part. Third part.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a transcript that lands while its question's save is in flight", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) await gate;
        return save(id, turns, options);
      });
      const { voice } = await connected({ api });
      act(() => voice.candidateSays("First part."));
      let late = "";
      act(() => {
        late = voice.candidateStarts(); // not transcribed yet
      });
      await act(async () => {
        await voice.handlers.nextQuestion("answered");
      });
      // The wait for the transcript times out, so question 1's save starts (held).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
      act(() => voice.transcribed(late, "Second part."));
      await act(async () => release());

      await waitFor(() =>
        expect(save).toHaveBeenCalledWith("s1", [turn("candidate", "Second part.", "q1")], expect.anything()),
      );
      const saved = await api.turns("s1");
      expect(saved.filter((t) => t.question_id === "q1").map((t) => t.content)).toEqual([
        CALL_QUESTIONS[0].prompt,
        "First part.",
        "Second part.",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a drop during the goodbye keeps speech still being transcribed, then scores it", async () => {
    const { api, voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "My only answer, cut off"); // never transcribed in full
    });
    await act(async () => {
      await voice.handlers.endInterview();
    });
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    act(() => voice.events.disconnected?.());

    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "My only answer, cut off" });
  });

  it("a drop keeps speech still being transcribed on a question the candidate had left", async () => {
    const { api, voice } = await connected();
    act(() => {
      const id = voice.candidateStarts();
      voice.heard(id, "Half an answer to one");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.events.disconnected?.());
    await carryOn();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(""); // nothing said on question 2

    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const saved = await api.turns("s1");
    expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Half an answer to one" });
  });

  /** Sets what performance.now() returns (ms), as the screen reads its clock. */
  function stubClock(start: number) {
    let now = start;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => now);
    return { at: (t: number) => void (now = t), restore: () => spy.mockRestore() };
  }

  /** Connects while the stubbed clock moves on to `upAt`: the connection comes up then. */
  async function connectedBetween(clock: ReturnType<typeof stubClock>, upAt: number) {
    const voice = new FakeVoice();
    voice.whileConnecting = () => clock.at(upAt);
    return connected({ voice });
  }

  const placeChooser = () => screen.getByRole("group", { name: "Which question was this answer for?" });

  it("a reply just after the agent starts explaining is no answer, though its earliest start is before", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870; // long before the audio began, so speech seems to begin early
      voice.whileConnecting = () => clock.at(1400);
      const { api } = await connected({ voice });
      act(() => voice.candidateSays("My answer to one."));
      clock.at(5000);
      await act(async () => {
        await voice.handlers.explainingAnswer();
      });
      clock.at(5600);
      let reply = "";
      act(() => {
        reply = voice.candidateStarts(4000);
      });
      act(() => voice.transcribed(reply, "Okay, go on."));
      await act(async () => {
        await voice.handlers.nextQuestion("answered");
      });
      await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("Okay, go on."));
      const saved = await api.turns("s1");
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "My answer to one." });
      const at = (content: string) => saved.find((t) => t.content === content)!.began_at!;
      expect(at("Okay, go on.")).toBeGreaterThanOrEqual(at("The interviewer started explaining the answer."));
    } finally {
      clock.restore();
    }
  });

  it("speech that began just after a jump, whose bounds cross it, is the candidate's to place, and scoring waits", async () => {
    const clock = stubClock(850); // connecting began at 850; the audio in fact began at 900
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870; // the answer was applied just before the audio began
      const { api } = await connected({ voice });
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let after = "";
      act(() => {
        after = voice.candidateStarts(4120); // began at 5020
      });
      act(() => voice.transcribed(after, "About question two."));
      expect(placeChooser()).not.toHaveTextContent("About question two."); // no transcript during the call
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(placeChooser()).toHaveTextContent("About question two."));
      await new Promise((r) => setTimeout(r, 20));
      expect(api.complete).not.toHaveBeenCalled(); // scoring waits for the candidate
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 2" }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q2: "About question two." });
    } finally {
      clock.restore();
    }
  });

  it("speech just after a jump is the candidate's to place when the connection came up before the microphone's audio", async () => {
    const clock = stubClock(700); // connecting began at 700, the connection was up at 1000; the audio began at 1500
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5400);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(3600); // began at 5100, on question 2
      });
      act(() => voice.transcribed(turn, "About question two."));
      // Nothing proves the audio began by the time the connection was up: it may be question 1 or 2.
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 2" }));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q2: "About question two." });
    } finally {
      clock.restore();
    }
  });

  it("leaving a question held behind an unplaced turn keeps the chooser usable, and saving resumes once it is placed", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; the estimate: the audio began at 1000; in fact at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let unplaced = "";
      act(() => {
        unplaced = voice.candidateStarts(4150); // could be question 1 or 2
      });
      act(() => voice.transcribed(unplaced, "Which one."));
      clock.at(6000);
      act(() => voice.candidateSays("Second.")); // question 2, held behind the unplaced turn
      clock.at(7000);
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // leaves question 2
      await new Promise((r) => setTimeout(r, 20)); // timers still run: no save loop holds the page
      const saved = () => vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns.map((t) => t.content));
      expect(saved()).not.toContain("Second."); // still held
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 2" }));
      await waitFor(() => expect(saved()).toContain("Second."));
      expect(saved().indexOf("Which one.")).toBeLessThan(saved().indexOf("Second."));
    } finally {
      clock.restore();
    }
  });

  it("a held follow-up keeps its place before what the candidate says next, once they place the turn it answers", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4150); // could be question 1 or 2
      });
      act(() => voice.transcribed(turn, "Three point five."));
      act(() => voice.responds("resp_amb")); // the reply to that turn, held
      act(() => voice.agentSays("Why does symmetry apply here?", "resp_amb"));
      clock.at(7000);
      act(() => voice.candidateSays("Because the die is fair.")); // on question 2, before the choice
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 2" }));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const order = (await api.turns("s1")).map((t) => t.content);
      const at = (text: string) => order.indexOf(text);
      expect(at("Three point five.")).toBeGreaterThanOrEqual(0);
      expect(at("Three point five.")).toBeLessThan(at("Why does symmetry apply here?"));
      expect(at("Why does symmetry apply here?")).toBeLessThan(at("Because the die is fair."));
    } finally {
      clock.restore();
    }
  });

  it.each([
    { chosen: "Question 2", screen: "Question 3 of 3", question: "q2" },
    { chosen: "Question 1", screen: "Question 2 of 3", question: "q1" },
  ])(
    "a reply to a turn the candidate places in $chosen follows them: its follow-up is saved there and its tool acts on it",
    async ({ chosen, screen: after, question }) => {
      const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
      try {
        const { api, voice } = await connectedBetween(clock, 1000);
        clock.at(5000);
        await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
        clock.at(5600);
        let turn = "";
        act(() => {
          turn = voice.candidateStarts(4150); // could be question 1 or 2
        });
        act(() => voice.transcribed(turn, "Three point five, because of symmetry."));
        act(() => voice.responds("resp_amb")); // the reply to that turn
        act(() => voice.agentSays("Why does symmetry apply here?", "resp_amb"));
        let result: string | undefined;
        let call!: Promise<string>;
        act(() => {
          call = voice.handlers.nextQuestion("answered", { responseId: "resp_amb" });
          void call.then((r) => (result = r));
        });
        await new Promise((r) => setTimeout(r, 20));
        expect(result).toBeUndefined(); // decided once the candidate says which question it was
        expect(progress()).toHaveTextContent("Question 2 of 3");
        const saved = () => vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns.map((t) => t.content));
        expect(saved()).not.toContain("Why does symmetry apply here?"); // held, under no question yet

        await userEvent.click(within(placeChooser()).getByRole("button", { name: chosen }));
        await act(async () => void (await call));
        expect(progress()).toHaveTextContent(after);
        if (question === "q2") expect(result).toBe(toolResults.next(2, CALL_QUESTIONS[2], 3));
        else expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
        await waitFor(async () =>
          expect((await api.turns("s1")).find((t) => t.content === "Why does symmetry apply here?")?.question_id).toBe(
            question,
          ),
        );
      } finally {
        clock.restore();
      }
    },
  );

  it("a reply begun before a jump reached the server, to a turn placed in the new question, is saved there but can't act on it", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      voice.holdAppMessages = true; // the jump is on its way to the server
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4150); // could be question 1 or 2
      });
      act(() => voice.transcribed(turn, "Three point five, because of symmetry."));
      act(() => voice.responds("resp_amb")); // begun before the server has the jump
      act(() => voice.agentSays("Why does symmetry apply here?", "resp_amb"));
      let result: string | undefined;
      let call!: Promise<string>;
      act(() => {
        call = voice.handlers.nextQuestion("answered", { responseId: "resp_amb" });
        void call.then((r) => (result = r));
      });
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 2" }));
      await act(async () => void (await call));
      // It began without the jump: it can't move the screen on from question 2…
      expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
      expect(progress()).toHaveTextContent("Question 2 of 3");
      act(() => voice.confirmAppMessages());
      voice.holdAppMessages = false;
      // …but it answered the speech on question 2: its follow-up is saved there.
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // leaving question 2 saves it
      await waitFor(async () =>
        expect((await api.turns("s1")).find((t) => t.content === "Why does symmetry apply here?")?.question_id).toBe(
          "q2",
        ),
      );
    } finally {
      clock.restore();
    }
  });

  it.each(["nextQuestion", "endInterview"] as const)(
    "a reply to a turn spanning a jump that the candidate leaves out can't act on the new question (%s)",
    async (tool) => {
      const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
      try {
        const { voice } = await connectedBetween(clock, 1000);
        clock.at(5000);
        await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000, confirmed at once
        clock.at(5600);
        let turn = "";
        act(() => {
          turn = voice.candidateStarts(4150); // could be question 1 or 2
        });
        act(() => voice.transcribed(turn, "Three point five, because of symmetry."));
        act(() => voice.responds("resp_amb")); // begun after the server has the jump
        let result: string | undefined;
        let call!: Promise<string>;
        act(() => {
          call =
            tool === "nextQuestion"
              ? voice.handlers.nextQuestion("answered", { responseId: "resp_amb" })
              : voice.handlers.endInterview({ responseId: "resp_amb" });
          void call.then((r) => (result = r));
        });
        await userEvent.click(within(placeChooser()).getByRole("button", { name: "Leave it out" }));
        await act(async () => void (await call));
        // Nobody says it answered question 2: it may have begun on question 1.
        if (tool === "nextQuestion") expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3));
        else expect(result).toMatch(/^Ignored:/);
        expect(progress()).toHaveTextContent("Question 2 of 3");
        expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();
      } finally {
        clock.restore();
      }
    },
  );

  it.each(["before", "during"] as const)(
    "a reply to speech that began before Ask again can't move the screen, even begun after the repeat reached the server (speech ended %s it)",
    async (when) => {
      const { voice } = await connected();
      let turn = "";
      act(() => {
        turn = voice.candidateStarts();
      });
      if (when === "before") act(() => voice.transcribed(turn, "Hmm, could you say that again?"));
      await new Promise((r) => setTimeout(r, 5));
      await userEvent.click(screen.getByRole("button", { name: /Ask again/ })); // confirmed at once
      if (when === "during") act(() => voice.transcribed(turn, "Hmm, could you say that again?"));
      act(() => voice.responds("resp_speech")); // the server's reply to that speech
      let result = "";
      await act(async () => {
        result = await voice.handlers.nextQuestion("answered", { responseId: "resp_speech" });
      });
      expect(result).toBe(toolResults.stale(0, CALL_QUESTIONS[0], 3));
      expect(progress()).toHaveTextContent("Question 1 of 3");
      // Speech after the repeat is answered as usual.
      act(() => voice.candidateSays("Thirty-five."));
      act(() => voice.responds("resp_answer"));
      await act(async () => {
        result = await voice.handlers.nextQuestion("answered", { responseId: "resp_answer" });
      });
      expect(progress()).toHaveTextContent("Question 2 of 3");
    },
  );

  it("a reply to a turn still being placed when the call is hidden is saved where the candidate places it after the reconnect", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice, hide, show } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4150); // could be question 1 or 2
      });
      act(() => voice.transcribed(turn, "Three point five, because of symmetry."));
      act(() => voice.responds("resp_amb")); // the reply to that turn
      act(() => voice.agentSays("Why does symmetry apply here?", "resp_amb"));
      let result: string | undefined;
      act(() => {
        void voice.handlers.nextQuestion("answered", { responseId: "resp_amb" }).then((r) => (result = r));
      });
      hide(); // mid-choice: the connection closes
      await waitFor(() => expect(result).toBe(toolResults.stale(1, CALL_QUESTIONS[1], 3))); // its tool is refused
      clock.at(9000);
      show(); // a new connection
      await waitFor(() => expect(voice.session.say).toHaveBeenCalledTimes(2));
      const saved = () => vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns.map((t) => t.content));
      expect(saved()).not.toContain("Why does symmetry apply here?"); // still held for the candidate's choice

      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 1" })); // the earlier visit
      expect(progress()).toHaveTextContent("Question 2 of 3"); // the refused tool moved nothing
      await waitFor(async () =>
        expect((await api.turns("s1")).find((t) => t.content === "Why does symmetry apply here?")?.question_id).toBe(
          "q1",
        ),
      );
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const all = await api.turns("s1");
      expect(all.filter((t) => t.content === "Why does symmetry apply here?")).toHaveLength(1);
      expect(all.find((t) => t.content === "Three point five, because of symmetry.")?.question_id).toBe("q1");
    } finally {
      clock.restore();
    }
  });

  it.each(["End", "a drop"])(
    "on %s, a reply to a turn whose transcript failed with nothing heard is still saved",
    async (ending) => {
      const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
      try {
        const { api, voice } = await connectedBetween(clock, 1000);
        act(() => voice.candidateSays("An answer to one.")); // something to score
        act(() => voice.responds("resp_one")); // the reply to it
        clock.at(5000);
        await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
        clock.at(5600);
        let turn = "";
        act(() => {
          turn = voice.candidateStarts(4150); // could be question 1 or 2
        });
        act(() => voice.candidateStops(turn));
        act(() => voice.responds("resp_amb")); // the reply to that turn
        act(() => voice.agentSays("Could you say that again?", "resp_amb"));
        act(() => voice.transcriptionFails(turn)); // nothing heard: there is nothing to place
        expect(screen.queryByRole("group", { name: "Which question was this answer for?" })).not.toBeInTheDocument();

        if (ending === "End") {
          await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
          await waitFor(() => expect(api.complete).toHaveBeenCalled());
        } else {
          act(() => voice.events.disconnected?.());
          await carryOn();
        }
        await waitFor(async () =>
          expect((await api.turns("s1")).find((t) => t.content === "Could you say that again?")?.question_id).toBe(
            "q2",
          ),
        );
      } finally {
        clock.restore();
      }
    },
  );

  it("a turn near a jump whose transcript failed with nothing heard holds no later answer back", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4150); // could be question 1 or 2
      });
      act(() => voice.transcriptionFails(turn)); // nothing heard
      clock.at(6000);
      act(() => voice.candidateSays("My answer to two."));
      clock.at(7000);
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // leaves question 2: it is saved
      const saved = () => vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns.map((t) => t.content));
      await waitFor(() => expect(saved()).toContain("My answer to two."));
    } finally {
      clock.restore();
    }
  });

  it("speech reported without a place in the audio after a jump is the candidate's to place, and saved where they say", async () => {
    const clock = stubClock(1000);
    try {
      const { api, voice } = await connected();
      clock.at(2000);
      act(() => voice.candidateSays("First thoughts.")); // on question 1, from 2000 at the earliest
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5400);
      let late = "";
      act(() => {
        late = voice.candidateStartsUntimed(); // a delayed speech start, with no audio_start_ms
      });
      act(() => voice.transcribed(late, "And one more thing."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 2", "Leave it out"]);
      await userEvent.click(choices[0]); // it was still about question 1
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = await api.turns("s1");
      const turn = (content: string) => saved.find((t) => t.content === content);
      expect(turn("And one more thing.")?.question_id).toBe("q1");
      expect(turn("And one more thing.")?.attempt_id).toBe(turn("First thoughts.")?.attempt_id);
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "First thoughts. And one more thing." });
    } finally {
      clock.restore();
    }
  });

  it("speech the server pads to before a jump, though it began after, is the candidate's to place", async () => {
    const clock = stubClock(700); // connecting began at 700
    try {
      const voice = new FakeVoice();
      voice.answerAt = 795; // the audio began between 795 and 805: tight bounds
      const { api } = await connected({ voice: Object.assign(voice, { whileConnecting: () => clock.at(805) }) });
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5250);
      let turn = "";
      act(() => {
        // Reported from 4100 of the audio (about 4900, before the jump): the
        // server's padding; the speech itself began 300 ms later, after it.
        turn = voice.candidateStarts(4100);
      });
      act(() => voice.transcribed(turn, "About question two."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 2", "Leave it out"]);
      await userEvent.click(choices[1]);
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q2: "About question two." });
    } finally {
      clock.restore();
    }
  });

  it("speech begun while a move waits for the screen to show it is the candidate's to place", async () => {
    const clock = stubClock(850); // connecting began at 850
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870; // the audio began between 870 and the first report
      const { api } = await connected({ voice });
      let turn = "";
      act(() => {
        clock.at(5000);
        void voice.handlers.nextQuestion("skipped"); // question 2 asked for at 5000
        clock.at(5600); // the render showing it hasn't committed yet
        turn = voice.candidateStarts(4500); // began 5370 at the earliest: question 1 still on screen
      }); // the screen shows question 2 only now
      act(() => voice.transcribed(turn, "Still about question one."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 2", "Leave it out"]);
      await userEvent.click(choices[0]);
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Still about question one." });
    } finally {
      clock.restore();
    }
  });

  it("a question passed over by two moves rendered together is never offered for a turn", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      act(() => {
        clock.at(5000);
        void voice.handlers.nextQuestion("skipped"); // question 2 asked for at 5000
        clock.at(5100);
        void voice.handlers.nextQuestion("skipped"); // question 3 at 5100, before any render showed question 2
      }); // one render shows question 3
      clock.at(5600);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4050); // between 4920 and 5950: across both moves
      });
      act(() => voice.transcribed(turn, "About the first one."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 3", "Leave it out"]);
      await userEvent.click(choices[0]);
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "About the first one." });
    } finally {
      clock.restore();
    }
  });

  it("a question passed over by two moves rendered together keeps the answer it had", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      clock.at(2000);
      await act(async () => {
        await voice.handlers.nextQuestion("skipped"); // question 2, shown at 2000
      });
      clock.at(3000);
      act(() => voice.transcribed(voice.candidateStarts(1700), "Question two's answer."));
      clock.at(4000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1
      act(() => {
        clock.at(6000);
        fireEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 again, asked for at 6000
        clock.at(6100);
        fireEvent.click(within(rail()).getAllByRole("button")[2]); // question 3, before any render showed question 2
      });
      expect(screen.getByText(/Question 3 of 3/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      // Question 2 never reappeared: its answer stands, with no empty attempt after it.
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q2: "Question two's answer." });
    } finally {
      clock.restore();
    }
  });

  it("a reply to a jump passed over by two moves rendered together is saved under the question on screen, not the one never shown", async () => {
    const { api, voice } = await connected();
    act(() => {
      fireEvent.click(within(rail()).getAllByRole("button")[1]); // question 2, asked for
      voice.respondsToApp("resp_jump2"); // its acknowledged reply begins at once
      voice.agentSays("Let's look at question two.", "resp_jump2");
      fireEvent.click(within(rail()).getAllByRole("button")[2]); // question 3, before any render showed question 2
    });
    expect(screen.getByText(/Question 3 of 3/)).toBeInTheDocument();
    act(() => {
      voice.agentStops();
      voice.audioDone("resp_jump2");
    });
    act(() => voice.candidateSays("Three and a half."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const turns = await api.turns("s1");
    const reply = turns.find((t) => t.content === "Let's look at question two.");
    const q1Marker = turns.find((t) => t.question_id === "q1" && t.content === askedText(CALL_QUESTIONS[0]));
    expect(reply?.question_id).toBe("q1");
    expect(reply?.attempt_id).toBe(q1Marker?.attempt_id);
    // No question-2 attempt without its marker.
    expect(turns.filter((t) => t.question_id === "q2")).toEqual([]);
  });

  it("speech reported between two moves rendered together is filed under neither the question passed over nor one asked for after the report", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      let turn = "";
      act(() => {
        clock.at(5000);
        fireEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 asked for at 5000
        clock.at(5050);
        turn = voice.candidateStarts(4050); // reported at 5050: began by then, around the first move
        clock.at(5100);
        fireEvent.click(within(rail()).getAllByRole("button")[2]); // question 3, before any render showed question 2
      });
      expect(screen.getByText(/Question 3 of 3/)).toBeInTheDocument();
      act(() => voice.transcribed(turn, "About the first one."));
      // Question 2 never appeared, and question 3 was asked for after the
      // speech was reported (it began before): question 1, without asking.
      expect(screen.queryByRole("group", { name: "Which question was this answer for?" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "About the first one." });
    } finally {
      clock.restore();
    }
  });

  it("a reply begun before a second move passed over the first, to speech that could have answered either, is saved with that speech", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      let turn = "";
      act(() => {
        clock.at(5000);
        fireEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 asked for at 5000
        clock.at(5050);
        turn = voice.candidateStarts(4050); // began around the first move: question 1 or 2
        voice.candidateStops(turn);
        voice.responds("resp_a"); // the server's reply to it begins: which visit it answers waits on the turn
        voice.agentSays("Good, go on.", "resp_a");
        clock.at(5100);
        fireEvent.click(within(rail()).getAllByRole("button")[2]); // question 3, before any render showed question 2
      });
      expect(screen.getByText(/Question 3 of 3/)).toBeInTheDocument();
      act(() => {
        voice.agentStops();
        voice.audioDone("resp_a");
      });
      act(() => voice.transcribed(turn, "About the first one."));
      // Question 2 never appeared: the turn is question 1's, without asking.
      expect(screen.queryByRole("group", { name: "Which question was this answer for?" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const turns = await api.turns("s1");
      const answer = turns.find((t) => t.content === "About the first one.");
      const reply = turns.find((t) => t.content === "Good, go on.");
      expect(answer?.question_id).toBe("q1");
      expect(reply?.question_id).toBe("q1");
      expect(reply?.attempt_id).toBe(answer?.attempt_id);
      expect(turns.filter((t) => t.question_id === "q2")).toEqual([]);
    } finally {
      clock.restore();
    }
  });

  it("after a reload of rows with no attempt ids, a start reported only after a revisit's answer was saved keeps that answer current", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[1]), question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q5", attempt_id: null },
    ]);
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      await connected({ api, voice });
      expect(progress()).toHaveTextContent("Question 3 of 3");
      clock.at(3000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // away
      clock.at(3500);
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // and back: a fresh attempt
      clock.at(4000);
      act(() => voice.candidateSays("New answer."));
      clock.at(4500);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // left: question 3 is saved
      await waitFor(async () => expect((await api.turns("s1")).some((t) => t.content === "New answer.")).toBe(true));
      clock.at(5000);
      let late = "";
      act(() => {
        late = voice.candidateStarts(1000); // began on the resumed attempt, reported only now
      });
      act(() => voice.transcribed(late, "Late words."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
      const turns = await api.turns("s1");
      const fresh = turns.find((t) => t.content === "New answer.")?.attempt_id;
      const lateAttempt = turns.find((t) => t.content === "Late words.")?.attempt_id;
      expect(lateAttempt).toBeTruthy();
      expect(lateAttempt).not.toBe(fresh); // kept with the attempt it began in
      expect(answersFromTurns(turns, CALL_QUESTIONS).q5).toBe("New answer."); // the revisit's answer stands
    } finally {
      clock.restore();
    }
  });

  it("after a reload of rows with no attempt ids, a start reported only after an empty revisit was saved joins the resumed answer", async () => {
    const api = fakeInterviewApi();
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), question_id: "q1", attempt_id: null },
      { speaker: "candidate", content: "Answer one.", question_id: "q1", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[1]), question_id: "q2", attempt_id: null },
      { speaker: "candidate", content: "Answer two.", question_id: "q2", attempt_id: null },
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[2]), question_id: "q5", attempt_id: null },
      { speaker: "candidate", content: "Part one.", question_id: "q5", attempt_id: null },
    ]);
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      await connected({ api, voice });
      expect(progress()).toHaveTextContent("Question 3 of 3");
      clock.at(3000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // away
      clock.at(3500);
      await userEvent.click(within(rail()).getAllByRole("button")[2]); // and back: a fresh attempt
      clock.at(4500);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // left with nothing said: its marker is saved
      await waitFor(async () =>
        expect((await api.turns("s1")).filter((t) => t.content === askedText(CALL_QUESTIONS[2]))).toHaveLength(3),
      );
      clock.at(5000);
      let late = "";
      act(() => {
        late = voice.candidateStarts(1000); // began on the resumed attempt, reported only now
      });
      act(() => voice.transcribed(late, "Part two."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      // Nothing said since bounds it: the candidate says it was the resumed visit.
      await userEvent.click(await screen.findByRole("button", { name: "Question 3 (visit 1)" }));
      await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
      const turns = await api.turns("s1");
      const [, resumed, revisit] = turns
        .filter((t) => t.content === askedText(CALL_QUESTIONS[2]))
        .map((t) => t.attempt_id);
      expect(resumed).toBeTruthy();
      expect(revisit).toBeTruthy();
      expect(turns.find((t) => t.content === "Part two.")?.attempt_id).toBe(resumed);
      // The empty revisit keeps the resumed answer, its late words included, as a reload and grading read it.
      expect(answersFromTurns(turns, CALL_QUESTIONS).q5).toBe("Part one. Part two.");
    } finally {
      clock.restore();
    }
  });

  it("speech begun before a typed follow-up stays before it, though its start is reported after the send", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      voice.holdTyped = true; // the server echoes the typed answer after it reports the speech
      const { api } = await connected({ voice });
      clock.at(1000);
      act(() => voice.transcribed(voice.candidateStarts(100), "So.")); // the audio began by 900
      clock.at(3000);
      await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "and to add");
      clock.at(5000);
      await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // sent at 5000
      clock.at(5100);
      let spoken = "";
      act(() => {
        spoken = voice.candidateStarts(3000); // began by 4250 (3870-4250), reported only now
        voice.releaseTyped();
      });
      act(() => voice.transcribed(spoken, "The expected value is three and a half,"));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
        q1: "So. The expected value is three and a half, and to add",
      });
    } finally {
      clock.restore();
    }
  });

  it("speech begun before a typed follow-up reads back before it when its start is reported after the typed answer is saved", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      clock.at(1000);
      act(() => voice.transcribed(voice.candidateStarts(100), "So.")); // the audio began by 900
      clock.at(3000);
      await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "and to add");
      clock.at(5000);
      await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // sent at 5000, echoed at once
      clock.at(5050);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2: question 1 is saved
      const saved = () => vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns);
      const savedAt = (content: string) => saved().findIndex((t) => t.content === content);
      // Stored, not just sent: only then is the speech's start reported.
      await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("and to add"));
      clock.at(5300);
      let spoken = "";
      act(() => {
        spoken = voice.candidateStarts(3000); // began by 4250 (3870-4250), on question 1: reported only now
      });
      act(() => voice.transcribed(spoken, "The expected value is three and a half,"));
      const speech = "The expected value is three and a half,";
      await waitFor(() => expect(savedAt(speech)).toBeGreaterThan(savedAt("and to add"))); // in a later batch
      expect(saved()[savedAt(speech)].began_at).toBeLessThan(saved()[savedAt("and to add")].began_at!);
      expect(saved()[savedAt(speech)].attempt_id).toBe(saved()[savedAt("and to add")].attempt_id);
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS).q1).toBe(
        "So. The expected value is three and a half, and to add",
      );
    } finally {
      clock.restore();
    }
  });

  it("speech reported without a place in the audio after a typed answer stays after it, as a reload reads it", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      clock.at(1000);
      act(() => voice.transcribed(voice.candidateStarts(100), "So."));
      clock.at(5000);
      await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "typed words,");
      await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // sent at 5000
      clock.at(20_000);
      act(() => voice.transcribed(voice.candidateStartsUntimed(), "and spoken ones."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS).q1).toBe("So. typed words, and spoken ones.");
    } finally {
      clock.restore();
    }
  });

  it("speech filed again after a move passed over reads before a typed answer sent after it began, as a reload reads it", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      clock.at(5000);
      await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "typed words.");
      await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // sent at 5000
      let spoken = "";
      act(() => {
        clock.at(5050);
        void voice.handlers.nextQuestion("answered"); // question 2 asked for at 5050
        clock.at(5400);
        spoken = voice.candidateStarts(4000); // began between 4870 and 5400: question 1, or 2
        clock.at(5450);
        void voice.handlers.nextQuestion("skipped"); // question 3, before any render showed question 2
      });
      act(() => voice.transcribed(spoken, "Spoken first,"));
      expect(progress()).toHaveTextContent("Question 3 of 3");
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS).q1).toBe("Spoken first, typed words.");
    } finally {
      clock.restore();
    }
  });

  it("a typed answer echoed after its question is left is saved when the echo comes, with no other event", async () => {
    const clock = stubClock(850); // it stands still from the send on: a hold counted from there runs in full
    try {
      const voice = new FakeVoice();
      voice.holdTyped = true;
      const { api } = await connected({ voice });
      await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
      await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "My typed answer.");
      clock.at(5000);
      await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2: question 1 is saved
      await new Promise((r) => setTimeout(r, 20));
      const stored = async () => (await api.turns("s1")).map((t) => t.content);
      expect(await stored()).not.toContain("My typed answer."); // not echoed yet
      act(() => voice.releaseTyped());
      await waitFor(async () => expect(await stored()).toContain("My typed answer."), { timeout: 500 });
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS).q1).toBe("My typed answer.");
    } finally {
      clock.restore();
    }
  });

  it("speech begun once the move is on screen is filed under the new question", async () => {
    const clock = stubClock(850);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 870;
      const { api } = await connected({ voice });
      clock.at(5000);
      await act(async () => {
        await voice.handlers.nextQuestion("skipped"); // shown at 5000
      });
      clock.at(5600);
      act(() => voice.transcribed(voice.candidateStarts(4500), "About question two."));
      expect(screen.queryByRole("group", { name: "Which question was this answer for?" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q2: "About question two." });
    } finally {
      clock.restore();
    }
  });

  it("a turn reported 2 s late, with no answer time, is the candidate's to place rather than filed after the jump", async () => {
    const clock = stubClock(0); // connecting began at 0, and so did the audio; connected at 2000
    try {
      const { voice } = await connectedBetween(clock, 2000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(6500);
      let turn = "";
      act(() => {
        turn = voice.candidateStarts(4500); // began at 4500, on question 1; reported 2 s late
      });
      act(() => voice.transcribed(turn, "Before the jump."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 2", "Leave it out"]);
    } finally {
      clock.restore();
    }
  });

  it("speech whose span mostly lies after a jump, though it began before, goes where the candidate says", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; the estimate: the audio began at 1000; in fact at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let before = "";
      act(() => {
        before = voice.candidateStarts(4150); // began at 4950; estimated 5150, after the jump
      });
      act(() => voice.transcribed(before, "Just before."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual(["Question 1", "Question 2", "Leave it out"]);
      await userEvent.click(choices[0]);
      expect(screen.queryByRole("group", { name: "Which question was this answer for?" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Just before." });
    } finally {
      clock.restore();
    }
  });

  it("a turn that could belong to either visit of a question shown twice goes to the visit the candidate picks", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5150);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1 at 5150
      act(() => voice.candidateSays("Second try.")); // the new attempt's answer
      clock.at(5600);
      let late = "";
      act(() => {
        late = voice.candidateStarts(4150); // began at 4950, in the first visit; its span (4150-5200) crosses both moves
      });
      act(() => voice.transcribed(late, "First thoughts."));
      const choices = within(placeChooser()).getAllByRole("button");
      expect(choices.map((b) => b.textContent)).toEqual([
        "Question 1 (visit 1)",
        "Question 2",
        "Question 1 (visit 2)",
        "Leave it out",
      ]);
      await userEvent.click(choices[0]);
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = await api.turns("s1");
      const attemptOf = (content: string) => saved.find((t) => t.content === content)?.attempt_id;
      expect(attemptOf("First thoughts.")).toBeDefined();
      expect(attemptOf("First thoughts.")).not.toBe(attemptOf("Second try.")); // saved with the first visit's attempt
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Second try." }); // a reload keeps the new answer
    } finally {
      clock.restore();
    }
  });

  it("a drop with a turn waiting to be placed hands over once the candidate places it", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      act(() => voice.candidateSays("Answer one."));
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let id = "";
      act(() => {
        id = voice.candidateStarts(4150); // could be either question
      });
      act(() => voice.transcribed(id, "More on question one."));
      act(() => voice.events.disconnected?.());
      expect(stopped()).not.toBeInTheDocument(); // waits for the choice
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Question 1" }));
      await carryOn(/connection dropped\./);
      expect(progress()).toHaveTextContent("Question 2 of 3");
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue(""); // not question 2's draft
      await waitFor(() =>
        expect(vi.mocked(api.saveTurns).mock.calls.flatMap(([, turns]) => turns)).toContainEqual(
          turn("candidate", "More on question one.", "q1"),
        ),
      );
    } finally {
      clock.restore();
    }
  });

  it("End with a turn left unplaced says so, and leaving it out ends the interview without it", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      act(() => voice.candidateSays("Answer one."));
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let id = "";
      act(() => {
        id = voice.candidateStarts(4150); // could be either question
      });
      act(() => voice.transcribed(id, "Mumbled aside."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      expect(
        await screen.findByText("Choose a question for the answer above, or leave it out, to finish."),
      ).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 20));
      expect(api.complete).not.toHaveBeenCalled();
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Leave it out" }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = await api.turns("s1");
      expect(saved.map((t) => t.content)).not.toContain("Mumbled aside.");
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Answer one." });
    } finally {
      clock.restore();
    }
  });

  it("a drop with a turn waiting to be placed saves the complete answers first: leaving at the prompt loses none, and scores nothing", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) throw new Error("offline"); // the move's save of question 1 fails
        return save(id, turns, options);
      });
      const voice = new FakeVoice();
      voice.whileConnecting = () => clock.at(1000);
      const { unmount } = await connected({ api, voice });
      act(() => voice.candidateSays("Answer one."));
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
      clock.at(5600);
      let id = "";
      act(() => {
        id = voice.candidateStarts(4150); // could be either question
      });
      act(() => voice.transcribed(id, "Mumbled aside."));
      act(() => voice.events.disconnected?.());
      expect(await screen.findByText(/Choose a question for the answer above/)).toBeInTheDocument();
      await waitFor(async () => expect((await api.turns("s1")).map((t) => t.content)).toContain("Answer one."));
      unmount(); // left at the prompt
      await new Promise((r) => setTimeout(r, 20));
      expect(api.complete).not.toHaveBeenCalled();
      expect((await api.turns("s1")).map((t) => t.content)).not.toContain("Mumbled aside."); // never placed
    } finally {
      clock.restore();
    }
  });

  it("a drop with a turn left unplaced says so, and leaving it out hands over without it", async () => {
    const clock = stubClock(700); // connecting began at 700, connected at 1000; in fact the audio began at 800
    try {
      const { api, voice } = await connectedBetween(clock, 1000);
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5600);
      let id = "";
      act(() => {
        id = voice.candidateStarts(4150); // could be either question
      });
      act(() => voice.transcribed(id, "Mumbled aside."));
      act(() => voice.events.disconnected?.());
      expect(
        await screen.findByText(
          "The voice call dropped. Choose a question for the answer above, or leave it out, to carry on.",
        ),
      ).toBeInTheDocument();
      await userEvent.click(within(placeChooser()).getByRole("button", { name: "Leave it out" }));
      await carryOn(/connection dropped\./);
      expect(progress()).toHaveTextContent("Question 2 of 3");
      expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("");
      await new Promise((r) => setTimeout(r, 20));
      expect(
        vi
          .mocked(api.saveTurns)
          .mock.calls.flatMap(([, turns]) => turns)
          .map((t) => t.content),
      ).not.toContain("Mumbled aside.");
    } finally {
      clock.restore();
    }
  });

  it("bounds the audio clock by the server's reports when the audio began before the call connected", async () => {
    const clock = stubClock(1000); // connected at 1000, but the audio began at 0
    try {
      const { api, voice } = await connected();
      clock.at(1300);
      let first = "";
      act(() => {
        first = voice.candidateStarts(1200); // began at 1200 of the audio, reported at 1300
      });
      act(() => voice.transcribed(first, "Hello."));
      clock.at(5000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2 at 5000
      clock.at(5400);
      let late = "";
      act(() => {
        late = voice.candidateStarts(3500); // began at 3500, 1.5 s before the jump
      });
      act(() => voice.transcribed(late, "Still on one."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      // Read against the connect time alone, it would look like 4500: too near the jump.
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Hello. Still on one." });
    } finally {
      clock.restore();
    }
  });

  it("a turn reported only after the candidate came back stays with the earlier attempt", async () => {
    const clock = stubClock(1000);
    try {
      const { api, voice } = await connected();
      clock.at(1100);
      act(() => voice.events.candidateSpeaking?.(false, 100)); // a report: the audio began by 1000
      clock.at(3000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
      clock.at(6000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1: a new attempt
      clock.at(6500);
      let early = "";
      act(() => {
        early = voice.candidateStarts(1000); // began at 2000, during the first visit
      });
      act(() => voice.transcribed(early, "First try."));
      act(() => voice.candidateSays("Second try.")); // no start time: the question on screen
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = await api.turns("s1");
      expect(saved.filter((t) => t.question_id === "q1").map((t) => t.content)).toEqual([
        CALL_QUESTIONS[0].prompt,
        "First try.",
        CALL_QUESTIONS[0].prompt,
        "Second try.",
      ]);
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Second try." });
    } finally {
      clock.restore();
    }
  });

  it("a turn of an earlier attempt reported after the newer attempt was saved is saved with its own attempt", async () => {
    const clock = stubClock(1000);
    try {
      const { api, voice } = await connected();
      const q1 = async () => (await api.turns("s1")).filter((t) => t.question_id === "q1");
      clock.at(3000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
      clock.at(6000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1: a new attempt
      act(() => voice.candidateSays("Second try.")); // no start time: the question on screen
      clock.at(7000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // leaves it: the newer attempt is saved
      await waitFor(async () => expect((await q1()).map((t) => t.content)).toContain("Second try."));

      clock.at(7400);
      let early = "";
      act(() => {
        early = voice.candidateStarts(1000); // began at 2000, during the first visit, reported only now
      });
      act(() => voice.transcribed(early, "First try."));
      await waitFor(async () => expect((await q1()).map((t) => t.content)).toContain("First try."));

      const saved = await q1();
      const [firstMarker, secondMarker] = saved.filter((t) => t.speaker === "interviewer");
      expect(firstMarker.attempt_id).not.toBe(secondMarker.attempt_id);
      const attemptOf = (content: string) => saved.find((t) => t.content === content)?.attempt_id;
      expect(attemptOf("First try.")).toBe(firstMarker.attempt_id);
      expect(attemptOf("Second try.")).toBe(secondMarker.attempt_id);
      // Saved after the newer attempt, the first attempt's words still read back with it: the answer is the newer one.
      expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "Second try." });
    } finally {
      clock.restore();
    }
  });

  it("a turn of an earlier attempt reported out of order, after the newer attempt's speech, is kept and saved", async () => {
    const clock = stubClock(1000);
    try {
      const voice = new FakeVoice();
      voice.answerAt = 990; // the audio began no earlier than this
      const { api } = await connected({ voice });
      clock.at(3000);
      await userEvent.click(within(rail()).getAllByRole("button")[1]); // question 2
      clock.at(6000);
      await userEvent.click(within(rail()).getAllByRole("button")[0]); // back to question 1
      clock.at(6450); // reported promptly: its span lies after the move
      let later = "";
      act(() => {
        later = voice.candidateStarts(5400); // began at 6400, on the new attempt
      });
      act(() => voice.transcribed(later, "Second try."));
      let stray = "";
      act(() => {
        stray = voice.candidateStarts(1000); // out of order: began at 2000, during the first visit
      });
      act(() => voice.transcribed(stray, "First try."));
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const saved = await api.turns("s1");
      expect(saved.map((t) => t.content)).toContain("First try."); // the scorer reads every word said
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({ q1: "Second try." });
    } finally {
      clock.restore();
    }
  });

  it("a reply to the candidate during the wrap-up isn't the goodbye: the app asks for it after", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    act(() => voice.candidateSays("Wait, how is it scored?")); // during the wrap-up
    act(() => voice.agentReplies("resp_answer", "You'll see the feedback next."));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Saving your answers…")).not.toBeInTheDocument();
    expect(lastSaid(voice)).toMatch(/^\[Interview app\] The interview is over\. Close it now/);

    act(() => voice.appReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("a typed answer's reply queued when the agent ends the interview isn't the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "One more point.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // its reply is queued
    const before = voice.said;
    await act(async () => {
      await voice.handlers.endInterview(); // the reply under way ends the interview
    });
    act(() => voice.appReplies("resp_typed", "Good point.")); // the queued reply starts first and plays out
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Saving your answers…")).not.toBeInTheDocument(); // not ending on it
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    expect(voice.said).toBe(before); // the server goes on by itself after the tool: nothing to ask for
    act(() => voice.agentReplies("resp_bye", "Thanks for your time, good luck.")); // the tool's own continuation
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("a typed answer's reply that plays during the wrap-up while the candidate speaks doesn't bring the goodbye on", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "One more point.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // its reply is queued
    await userEvent.click(screen.getByRole("button", { name: "Unmute" })); // typing muted them: they unmute to speak
    voice.session.mute.mockClear();
    const typedAsked = voice.said;
    await act(async () => {
      await voice.handlers.endInterview();
    });
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // the candidate speaks during the wrap-up, and goes on
    });
    const said = voice.said;
    act(() => voice.appReplies("resp_typed", "Good point.", typedAsked)); // the queued reply plays out meanwhile
    await new Promise((r) => setTimeout(r, 20));
    expect(voice.said).toBe(said); // the goodbye isn't asked for: the speech has no reply yet
    expect(voice.session.mute).not.toHaveBeenCalledWith(true); // they aren't cut off
    expect(screen.queryByText("Saving your answers…")).not.toBeInTheDocument();
    act(() => voice.transcribed(turn, "And one last thing about scoring."));
    act(() => voice.agentReplies("resp_answer", "You'll see the feedback next.")); // the reply to the speech
    expect(lastSaid(voice)).toMatch(/^\[Interview app\] The interview is over\. Close it now/);
    act(() => voice.appReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect((await api.turns("s1")).map((t) => t.content)).toContain("And one last thing about scoring.");
  });

  it("after Skip on the last question, a typed answer's reply asked for before the skip isn't the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "A typed thought.");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ })); // its reply is asked for now
    const typedAsked = voice.said;
    await userEvent.click(screen.getByRole("button", { name: "Skip" })); // the server has the skip at once
    expect(screen.getByText("Wrapping up…")).toBeInTheDocument();
    act(() => voice.appReplies("resp_typed", "Interesting.", typedAsked)); // the typed answer's reply starts now
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Saving your answers…")).not.toBeInTheDocument(); // not ending on it
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    act(() => voice.appReplies("resp_bye", "That's the interview, thanks for your time."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("speech under way when the agent ends the interview is answered first: that reply isn't the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    let turn = "";
    act(() => {
      turn = voice.candidateStarts(); // still speaking as the tool runs
    });
    await act(async () => {
      await voice.handlers.endInterview();
    });
    act(() => voice.transcribed(turn, "Oh, and one more thing."));
    act(() => voice.agentReplies("resp_answer", "Noted, thank you.")); // the reply to that speech, played out first
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    expect(lastSaid(voice)).toMatch(/^\[Interview app\] The interview is over\. Close it now/);

    act(() => voice.appReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("a second interruption during the wrap-up doesn't let the interrupted reply ask for the goodbye", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    act(() => voice.candidateSays("Wait, how is it scored?")); // during the wrap-up
    act(() => {
      voice.responds("resp_answer");
      voice.agentSays("You'll see the feedback", "resp_answer");
    });
    let more = "";
    act(() => {
      voice.agentInterrupted(); // the candidate cuts in again
      more = voice.candidateStarts(); // still talking
    });
    const said = vi.mocked(voice.session.say).mock.calls.length;
    act(() => voice.audioDone("resp_answer")); // the interrupted reply's audio completes late
    await new Promise((r) => setTimeout(r, 20));
    expect(vi.mocked(voice.session.say).mock.calls.length).toBe(said); // no wrap-up request yet
    expect(lastSaid(voice)).not.toMatch(/The interview is over\. Close it now/);

    act(() => voice.transcribed(more, "And when do I get it?"));
    act(() => voice.agentReplies("resp_answer2", "Right after this call."));
    await waitFor(() => expect(lastSaid(voice)).toMatch(/^\[Interview app\] The interview is over\. Close it now/));
  });

  it("a turn begun while the wrap-up request is on its way keeps the next reply from counting as the goodbye", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    await act(async () => {
      await voice.handlers.endInterview();
    });
    act(() => voice.candidateSays("Wait, how is it scored?")); // during the wrap-up
    voice.holdAppMessages = true; // the wrap-up request is on its way
    act(() => voice.agentReplies("resp_answer", "You'll see the feedback next."));
    expect(lastSaid(voice)).toMatch(/^\[Interview app\] The interview is over\. Close it now/);
    const requests = vi.mocked(voice.session.say).mock.calls.length;
    act(() => voice.candidateSays("And when?")); // before the server has the request
    act(() => voice.confirmAppMessages());
    voice.holdAppMessages = false;
    act(() => voice.agentReplies("resp_when", "Right after this call.")); // answers the new turn
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled(); // not taken for the goodbye
    expect(vi.mocked(voice.session.say).mock.calls.length).toBe(requests + 1); // the app asks for it again
    act(() => voice.appReplies("resp_bye", "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("an earlier reply's line already in doesn't stand in for a goodbye whose line isn't registered yet", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    act(() => voice.responds("resp_ack"));
    await act(async () => {
      await voice.handlers.endInterview(); // called by resp_ack
    });
    act(() => voice.agentSays("Sure, let's stop there.", "resp_ack")); // lands after closing began
    act(() => voice.agentStops());
    act(() => voice.responds("resp_bye"));
    act(() => voice.audioDone("resp_bye")); // its audio stopped before its line was registered
    await new Promise((r) => setTimeout(r, 20));
    expect(api.complete).not.toHaveBeenCalled();
    expect(voice.session.close).not.toHaveBeenCalled();
    act(() => voice.agentSays("Thanks for your time, good luck.", "resp_bye"));
    act(() => voice.agentStops());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

  it("the goodbye ends the call only once its own words are in, not an earlier reply's", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("My answer."));
    act(() => voice.responds("resp_ack"));
    await act(async () => {
      await voice.handlers.endInterview({ responseId: "resp_ack" });
    });
    // The tool-calling reply's acknowledgment lands after closing began.
    act(() => voice.agentSays("Sure, let's wrap up.", "resp_ack"));
    act(() => voice.agentStops());
    // The goodbye plays to the end before its transcript arrives.
    let line = "";
    act(() => {
      voice.responds("resp_bye");
      line = voice.agentLineStarts("resp_bye");
    });
    act(() => {
      voice.agentStops();
      voice.audioDone("resp_bye");
    });
    await new Promise((r) => setTimeout(r, 20));
    // Still waiting for the goodbye's words, not ending on the acknowledgment's
    // (ending would only wait a short drain for them).
    expect(screen.queryByText("Saving your answers…")).not.toBeInTheDocument();
    expect(voice.session.mute).not.toHaveBeenCalled();

    act(() => voice.agentLineDone(line, "Thanks for your time, good luck."));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect((await api.turns("s1")).map((t) => t.content)).toContain("Thanks for your time, good luck.");
  });

  it("a reply the server began before it learned of a jump can't move the screen, and its words stay with the question before", async () => {
    const { api, voice } = await connected();
    voice.holdAppMessages = true;
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.responds("resp_old")); // its creation was in flight during the jump
    act(() => voice.confirmAppMessages());
    act(() => voice.agentSays("Good, so the expectation is three point five.", "resp_old"));
    let result = "";
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_old" });
    });
    expect(result).toMatch(/^Ignored:/);
    expect(progress()).toHaveTextContent("Question 2 of 3");
    await act(async () => {
      result = await voice.handlers.endInterview({ responseId: "resp_old" });
    });
    expect(screen.queryByText("Wrapping up…")).not.toBeInTheDocument();

    // The reply to the jump, begun once the server had it, is acted on.
    act(() => voice.responds("resp_jump"));
    act(() => voice.agentSays("Question two, then.", "resp_jump"));
    await act(async () => {
      result = await voice.handlers.nextQuestion("answered", { responseId: "resp_jump" });
    });
    expect(progress()).toHaveTextContent("Question 3 of 3");

    act(() => voice.candidateSays("An answer to three."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    const questionOf = (text: string) => saved.find((t) => t.content === text)?.question_id;
    expect(questionOf("Good, so the expectation is three point five.")).toBe("q1");
    expect(questionOf("Question two, then.")).toBe("q2");
  });

  it("an interviewer line the server named before a jump, but that reached the history after it, stays with the question before", async () => {
    const { api, voice } = await connected();
    act(() => voice.responds("resp_q1"));
    let id = "";
    act(() => {
      id = voice.agentLineAnnounced("resp_q1");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[1]); // jump to question 2
    act(() => voice.agentLineShows(id, "Right, and what is the variance?"));
    act(() => voice.agentStops());
    act(() => voice.candidateSays("Answer two."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    const saved = await api.turns("s1");
    expect(saved.find((t) => t.content === "Right, and what is the variance?")?.question_id).toBe("q1");
    expect(saved.find((t) => t.content === "Answer two.")?.question_id).toBe("q2");
  });

  it("a fatal SDK error hands over to the read-aloud call; a harmless one is ignored", async () => {
    const { voice } = await connected();
    act(() => voice.events.error?.({ code: "response_cancel_not_active", message: "nothing to cancel", fatal: false }));
    expect(stopped()).not.toBeInTheDocument();
    expect(voice.session.close).not.toHaveBeenCalled();

    act(() => voice.candidateSays("My answer so far."));
    act(() => voice.events.error?.({ code: "session_expired", message: "Too long", fatal: true }));
    await carryOn(/ran into a problem\./);
    expect(voice.session.close).toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveValue("My answer so far.");
  });
});
