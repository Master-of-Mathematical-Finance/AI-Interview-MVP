import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import type { Feedback, InterviewApi, SaveOptions, TurnIn } from "@/lib/interview/api";
import { answersFromTurns, askedText } from "@/lib/interview/voice-agent";
import {
  clearOpenAIKey,
  readKeyStorage,
  savedKeyIs,
  saveOpenAIKey,
  setKeyStorage,
  type KeyStorage,
} from "@/lib/openai-key";
import { answers, FakeRecognition, heard } from "@/test/fake-recognition";
import { CALL_QUESTIONS, FEEDBACK, fakeInterviewApi, fakeSpeaker, session } from "@/test/fake-interview";

import { InterviewCall } from "./interview-call";
import { SAVE_TIMEOUT_MS } from "./voice-call";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

async function renderCall({
  api = fakeInterviewApi(),
  speaker = fakeSpeaker(),
  recognition = FakeRecognition as typeof FakeRecognition | null,
  pointsFrom = undefined as string | undefined,
} = {}) {
  render(
    <ToastProvider>
      <InterviewCall
        sessionId="s1"
        voice="coral"
        api={api}
        speaker={speaker}
        recognition={recognition}
        pointsFrom={pointsFrom}
      />
    </ToastProvider>,
  );
  await screen.findByRole("region", { name: "Mock interview" });
  return { api, speaker };
}

const rail = () => screen.getByRole("list", { name: "Questions" });
const progress = () => screen.getByText(/^Question \d of \d$/);

describe("InterviewCall", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    document.body.className = "";
  });

  it("reads the first question aloud in the chosen voice", async () => {
    const { api, speaker } = await renderCall();
    await waitFor(() => expect(speaker.play).toHaveBeenCalledTimes(1));
    expect(api.speech).toHaveBeenCalledWith("s1", "q1", "coral", "first");
    expect(speaker.play).toHaveBeenCalledWith(expect.any(Blob));
    expect(document.querySelector(".call__question")).toHaveTextContent("Tell me about yourself.");
    expect(document.body).toHaveClass("in-call");
  });

  it("a reload mid-interview picks up after the saved answers, and End scores them though nothing new was said", async () => {
    const api = fakeInterviewApi();
    const [first] = (await api.session("s1")).questions;
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(first), question_id: first.id, attempt_id: "before" },
      { speaker: "candidate", content: "Answer one.", question_id: first.id, attempt_id: "before" },
    ]);
    await renderCall({ api });
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled();
    expect(answersFromTurns(await api.turns("s1"), (await api.session("s1")).questions)).toEqual({
      [first.id]: "Answer one.",
    });
  });

  it("a reload whose saved answers never load offers Try again, which loads them and starts the call", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const turns = vi.mocked(api.turns);
      const real = turns.getMockImplementation()!;
      turns.mockImplementationOnce(() => new Promise(() => {})); // stalls, never settles
      render(
        <ToastProvider>
          <InterviewCall sessionId="s1" voice="coral" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
        </ToastProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS);
      });
      expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't load your saved answers");
      expect(api.complete).not.toHaveBeenCalled(); // the interview stays open
      turns.mockImplementation(real);
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(progress()).toHaveTextContent("Question 1 of 3"));
      expect(api.complete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a reload into the read-aloud call after an answer and an empty revisit keeps the answer and scores on End", async () => {
    const api = fakeInterviewApi();
    const [first] = (await api.session("s1")).questions;
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(first), question_id: first.id, attempt_id: "a1" },
      { speaker: "candidate", content: "Answer one.", question_id: first.id, attempt_id: "a1" },
      { speaker: "interviewer", content: askedText(first), question_id: first.id, attempt_id: "a2" }, // revisited, nothing said
    ]);
    await renderCall({ api });
    expect(answersFromTurns(await api.turns("s1"), (await api.session("s1")).questions)).toEqual({
      [first.id]: "Answer one.",
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(router.replace).not.toHaveBeenCalled(); // not sent back to set-up: the candidate did speak
  });

  it("uses the browser's voice when the server can't speak", async () => {
    const api = fakeInterviewApi({ speech: vi.fn(async () => Promise.reject(new ApiError(503, "off"))) });
    const { speaker } = await renderCall({ api });
    await waitFor(() =>
      expect(speaker.say).toHaveBeenCalledWith("Hi, thanks for joining. Let's get started. Tell me about yourself."),
    );
    expect(speaker.play).not.toHaveBeenCalled();
  });

  it("Read aloud replays the current question", async () => {
    const { api } = await renderCall();
    await waitFor(() => expect(api.speech).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole("button", { name: /Read aloud/ }));
    await waitFor(() => expect(api.speech).toHaveBeenLastCalledWith("s1", "q1", "coral", "none"));
  });

  it("never offers to type an answer, and says where to go on when the browser can't record one", async () => {
    await renderCall({ recognition: null });
    expect(
      await screen.findByText(/can't record your answers. Open this page in Chrome, Edge or Safari/),
    ).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Unmute/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Submit answer/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /End interview/ })).toBeEnabled();
  });

  it("shows the STAR board for behavioural questions and lights the parts covered", async () => {
    await renderCall();
    await waitFor(() => expect(screen.getByRole("button", { name: /Submit answer/ })).toBeInTheDocument());
    expect(screen.getByRole("heading", { name: /Answer with STAR/ })).toBeInTheDocument();
    await answers("During my internship I built a model");
    const parts = document.querySelectorAll(".board__star > li");
    expect([...parts].map((p) => p.classList.contains("is-hit"))).toEqual([true, false, true, false]);
  });

  it("shows what an earlier visit left on the board, each point once", async () => {
    const turn = (kind: "hint" | "point", content: string, question_id: string, attempt_id: string) =>
      ({ speaker: "interviewer", kind, content, question_id, attempt_id }) as const;
    const turns = [
      turn("hint", "Lead with your role", "q1", "a1"),
      turn("hint", "Lead with your role", "q1", "a2"),
      turn("point", "Result: a number", "q1", "a2"),
      turn("hint", "Name the model", "q2", "a3"),
    ];
    await renderCall({ api: fakeInterviewApi({ turns: vi.fn(async () => turns) }) });
    const items = screen.getByRole("region", { name: "Board" }).querySelectorAll(".board__item p");
    expect([...items].map((p) => p.textContent)).toEqual(["Key point 1: A number", "Hint 1: Lead with your role"]);
    expect(heard()).not.toBeInTheDocument(); // none of it is an answer
  });

  it("saves the question and the answer as turns, then moves to the next question", async () => {
    const { api } = await renderCall();
    await answers("I lead with results.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));

    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    const attempt = expect.any(String); // a new attempt, named by both
    expect(api.saveTurns).toHaveBeenCalledWith(
      "s1",
      [
        {
          speaker: "interviewer",
          content: "Tell me about yourself.",
          question_id: "q1",
          attempt_id: attempt,
          kind: "marker",
        },
        { speaker: "candidate", content: "I lead with results.", question_id: "q1", attempt_id: attempt, kind: "line" },
      ],
      expect.objectContaining({ batchId: expect.any(String) }),
    );
    const [marker, answer] = vi.mocked(api.saveTurns).mock.calls[0][1];
    expect(answer.attempt_id).toBe(marker.attempt_id);
    expect(within(rail()).getAllByRole("button")[0]).toHaveTextContent("I lead with results.");
    expect(within(rail()).getByRole("img", { name: "Answered" })).toBeInTheDocument();
    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(heard()).not.toBeInTheDocument();
    await waitFor(() => expect(api.speech).toHaveBeenLastCalledWith("s1", "q2", "coral", "next"));
  });

  it("keeps the answer on screen when saving fails", async () => {
    const api = fakeInterviewApi({ saveTurns: vi.fn(async () => Promise.reject(new Error("offline"))) });
    await renderCall({ api });
    await answers("My answer");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
    expect(progress()).toHaveTextContent("Question 1 of 3");
    expect(heard()).toHaveTextContent("My answer");
  });

  it.each([
    ["never reaches the server", false],
    ["is stored but its response is lost", true],
  ])(
    "a submitted answer whose save stalls (%s) is given up at the deadline, then sent again as it was and stored once",
    async (_case, stored) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const api = fakeInterviewApi();
        const save = api.saveTurns;
        let n = 0;
        api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
          if (++n === 1) {
            if (stored) await save(id, turns, options);
            return new Promise<void>(() => {}); // no answer ever comes back
          }
          return save(id, turns, options);
        });
        await renderCall({ api });
        await answers("I lead with results.");
        await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
        await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
        });
        expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Submit answer/ })).toBeEnabled(); // not held for ever
        expect(progress()).toHaveTextContent("Question 1 of 3");

        await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
        await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
        const [first, again] = vi.mocked(api.saveTurns).mock.calls;
        expect(again[2]?.batchId).toBe(first[2]?.batchId); // the same batch
        expect(again[1]).toEqual(first[1]); // the same attempt and payload
        const saved = await api.turns("s1");
        expect(saved.filter((t) => t.content === "I lead with results.")).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("a timed-out submission that commits after a changed answer is sent can't replace it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let commitLate!: () => Promise<void>;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) {
          commitLate = () => save(id, turns, options); // the server commits it only later
          return new Promise<void>(() => {}); // and its response never comes
        }
        return save(id, turns, options);
      });
      await renderCall({ api });
      await answers("First draft.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();

      await answers("The correction.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
      await act(async () => {
        await commitLate(); // the first request lands after the correction was sent
      });

      const saved = await api.turns("s1");
      expect(answersFromTurns(saved, CALL_QUESTIONS)).toEqual({
        [CALL_QUESTIONS[0].id]: "First draft. The correction.",
      });
      expect(saved.filter((t) => t.content === "First draft.")).toHaveLength(1); // stored once, before it
    } finally {
      vi.useRealTimers();
    }
  });

  it("an answer recovered while another question's answer is saved shows on the rail and in the summary", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) return new Promise<void>(() => {}); // stalls
        return save(id, turns, options);
      });
      await renderCall({ api });
      await answers("Question one, recovered.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
      expect(within(rail()).queryByRole("img", { name: "Answered" })).not.toBeInTheDocument();

      await userEvent.click(within(rail()).getAllByRole("button")[1]); // on to question 2
      await answers("Question two.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await waitFor(() => expect(progress()).toHaveTextContent("Question 3 of 3"));
      expect(within(rail()).getAllByRole("img", { name: "Answered" })).toHaveLength(2); // both stored

      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(await screen.findByText("Question one, recovered.")).toBeInTheDocument();
      expect(screen.getByText("Question two.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("End waits for a timed-out submission to be stored before scoring", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        if (++n === 1) return new Promise<void>(() => {}); // stalls
        return save(id, turns, options);
      });
      await renderCall({ api });
      await answers("Given up on.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      const [first, again] = vi.mocked(api.saveTurns).mock.calls;
      expect(again[2]?.batchId).toBe(first[2]?.batchId); // sent again before scoring, as it was
      expect(vi.mocked(api.saveTurns).mock.invocationCallOrder[1]).toBeLessThan(
        vi.mocked(api.complete).mock.invocationCallOrder[0],
      );
      expect(await screen.findByText("Given up on.")).toBeInTheDocument(); // in the summary's answers
    } finally {
      vi.useRealTimers();
    }
  });

  it("an answer saved while the screen is hidden moves on, but the next question is read only once it is shown again", async () => {
    const api = fakeInterviewApi();
    const speaker = fakeSpeaker();
    const save = api.saveTurns;
    let land!: () => void;
    api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
      await new Promise<void>((r) => (land = r)); // held until the screen is hidden
      return save(id, turns, options);
    });
    const ui = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewCall sessionId="s1" voice="coral" api={api} speaker={speaker} recognition={FakeRecognition} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(ui("visible"));
    await screen.findByRole("region", { name: "Mock interview" });
    await waitFor(() => expect(speaker.play).toHaveBeenCalledTimes(1)); // question 1
    await answers("My answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(1));

    rerender(ui("hidden")); // left while the save is in flight
    await act(async () => land()); // it is saved
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(api.speech).not.toHaveBeenCalledWith("s1", "q2", "coral", expect.anything()); // nothing read while away
    expect(speaker.play).toHaveBeenCalledTimes(1);

    rerender(ui("visible"));
    await waitFor(() => expect(api.speech).toHaveBeenLastCalledWith("s1", "q2", "coral", "none"));
    await waitFor(() => expect(speaker.play).toHaveBeenCalledTimes(2)); // read once it is back
    expect(progress()).toHaveTextContent("Question 2 of");
  });

  it("an answer stored by End's retry while the screen is hidden is in the summary once it is shown again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const save = api.saveTurns;
      let land!: () => void;
      let n = 0;
      api.saveTurns = vi.fn(async (id: string, turns: TurnIn[], options?: SaveOptions) => {
        n += 1;
        if (n === 1) return new Promise<void>(() => {}); // stalls
        if (n === 2) await new Promise<void>((r) => (land = r)); // End's retry, held
        return save(id, turns, options);
      });
      const ui = (mode: "visible" | "hidden") => (
        <ToastProvider>
          <Activity mode={mode}>
            <InterviewCall
              sessionId="s1"
              voice="coral"
              api={api}
              speaker={fakeSpeaker()}
              recognition={FakeRecognition}
            />
          </Activity>
        </ToastProvider>
      );
      const { rerender } = render(ui("visible"));
      await screen.findByRole("region", { name: "Mock interview" });
      await answers("Recovered answer.");
      await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_TIMEOUT_MS + 100);
      });
      expect(await screen.findByText(/Couldn't save that answer/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await waitFor(() => expect(api.saveTurns).toHaveBeenCalledTimes(2));

      rerender(ui("hidden")); // left while the retry is in flight
      await act(async () => land()); // it lands: stored
      expect(api.complete).not.toHaveBeenCalled(); // nothing scored from a hidden screen

      rerender(ui("visible"));
      await waitFor(() => expect(api.complete).toHaveBeenCalled());
      expect(await screen.findByText("Recovered answer.")).toBeInTheDocument(); // in the summary
    } finally {
      vi.useRealTimers();
    }
  });

  it("hidden and shown again, the call's clock keeps counting from when the call began", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi();
      const ui = (mode: "visible" | "hidden") => (
        <ToastProvider>
          <Activity mode={mode}>
            <InterviewCall
              sessionId="s1"
              voice="coral"
              api={api}
              speaker={fakeSpeaker()}
              recognition={FakeRecognition}
            />
          </Activity>
        </ToastProvider>
      );
      const { rerender } = render(ui("visible"));
      await screen.findByRole("region", { name: "Mock interview" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(rail().parentElement).toHaveTextContent("1:05");

      rerender(ui("hidden"));
      rerender(ui("visible"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(rail().parentElement).toHaveTextContent("1:06"); // not back to 0:01
    } finally {
      vi.useRealTimers();
    }
  });

  it("shown again after being hidden, the page keeps its call: no reload can take it back from scoring", async () => {
    const api = fakeInterviewApi();
    const ui = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewCall sessionId="s1" voice="coral" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(ui("visible"));
    await screen.findByRole("region", { name: "Mock interview" });
    await answers("An answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    rerender(ui("hidden"));
    rerender(ui("visible"));
    expect(api.session).toHaveBeenCalledTimes(1); // not loaded again
    expect(api.turns).toHaveBeenCalledTimes(1);
    expect(progress()).toHaveTextContent("Question 2 of 3"); // the same call, where it was
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(await screen.findByText(FEEDBACK.summary)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Mock interview" })).not.toBeInTheDocument();
  });

  it("Skip moves on without saving", async () => {
    const { api } = await renderCall();
    await userEvent.click(screen.getByRole("button", { name: /Skip/ }));
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(api.saveTurns).not.toHaveBeenCalled();
    expect(within(rail()).getByRole("img", { name: "Skipped" })).toBeInTheDocument();
  });

  it("jumps to any question from the rail", async () => {
    const { api } = await renderCall();
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    expect(progress()).toHaveTextContent("Question 3 of 3");
    await waitFor(() => expect(api.speech).toHaveBeenLastCalledWith("s1", "q5", "coral", "last"));
  });

  it("transcribes a spoken answer live and submits it", async () => {
    const { api } = await renderCall({ recognition: FakeRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    expect(FakeRecognition.last?.start).toHaveBeenCalled();
    expect(screen.getByText(/Listening/)).toBeInTheDocument();

    FakeRecognition.last!.say("So um I built a pricing model.");
    FakeRecognition.last!.say("and it worked", false);
    expect(screen.getByLabelText("Your answer so far")).toHaveTextContent(
      "So um I built a pricing model. and it worked",
    );
    expect(screen.getByText("um").tagName).toBe("MARK");

    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        [
          expect.objectContaining({ speaker: "interviewer" }),
          expect.objectContaining({
            speaker: "candidate",
            content: "So um I built a pricing model. and it worked",
            question_id: "q1",
          }),
        ],
        expect.anything(),
      ),
    );
  });

  it("holds End and the question list from the moment Submit is pressed, while dictation is still stopping", async () => {
    // Stopping recognition waits for the browser's onend, held here.
    class HeldRecognition extends FakeRecognition {
      stop = vi.fn();
    }
    const { api } = await renderCall({ recognition: HeldRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    FakeRecognition.last!.say("A spoken answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    expect(FakeRecognition.last!.stop).toHaveBeenCalled(); // still stopping

    const end = screen.getByRole("button", { name: /End interview/ });
    expect(end).toBeDisabled();
    fireEvent.click(end); // forced through: nothing happens
    fireEvent.click(within(rail()).getAllByRole("button")[2]);
    expect(progress()).toHaveTextContent("Question 1 of");

    act(() => FakeRecognition.last!.onend?.()); // the browser finishes stopping
    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        [
          expect.objectContaining({ speaker: "interviewer" }),
          expect.objectContaining({ speaker: "candidate", content: "A spoken answer.", question_id: "q1" }),
        ],
        expect.anything(),
      ),
    );
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of"));
    expect(api.complete).not.toHaveBeenCalled();
  });

  it.each([
    ["a rail jump", (): void => void fireEvent.click(within(rail()).getAllByRole("button")[2]), "Question 3 of"],
    ["Skip", (): void => void fireEvent.click(screen.getByRole("button", { name: /Skip/ })), "Question 2 of"],
  ])("holds End from the moment %s is pressed, while dictation is still stopping", async (_case, move, lands) => {
    class HeldRecognition extends FakeRecognition {
      stop = vi.fn();
    }
    const { api } = await renderCall({ recognition: HeldRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    FakeRecognition.last!.say("Thinking aloud.");
    act(() => move());
    expect(FakeRecognition.last!.stop).toHaveBeenCalled(); // still stopping

    const end = screen.getByRole("button", { name: /End interview/ });
    await waitFor(() => expect(end).toBeDisabled());
    fireEvent.click(end); // forced through: nothing happens
    expect(progress()).toHaveTextContent("Question 1 of");

    act(() => FakeRecognition.last!.onend?.()); // the browser finishes stopping
    await waitFor(() => expect(progress()).toHaveTextContent(lands));
    expect(screen.getByRole("button", { name: /End interview/ })).toBeEnabled();
    expect(api.complete).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("says so when the microphone is blocked, and Unmute tries again", async () => {
    await renderCall();
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    act(() => FakeRecognition.last!.onerror?.({ error: "not-allowed" }));
    expect(await screen.findByText(/We can't use your microphone. Allow it for this site/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await answers("Now it works.");
    expect(heard()).toHaveTextContent("Now it works.");
  });

  it("keeps what was heard when speech recognition can't reach its service, says where to go on, and Unmute tries again", async () => {
    const { api } = await renderCall();
    await answers("I would start with");
    FakeRecognition.last!.say("the payoff", false);
    act(() => FakeRecognition.last!.onerror?.({ error: "network" }));
    expect(await screen.findByText(/can't reach its speech service. Unmute to try again/)).toBeInTheDocument();
    expect(heard()).toHaveTextContent("I would start with the payoff");

    const failed = FakeRecognition.last!;
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    expect(FakeRecognition.last).not.toBe(failed);
    expect(screen.getByText(/Listening/)).toBeInTheDocument();
    FakeRecognition.last!.say("then hedge.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalled());
    const [, turns] = vi.mocked(api.saveTurns).mock.lastCall!;
    expect(turns.at(-1)!.content).toBe("I would start with the payoff then hedge.");
  });

  it("End counts what was said and not submitted, here and on a question left with words", async () => {
    const { api } = await renderCall();
    await answers("Half an answer to one.");
    await userEvent.click(screen.getByRole("button", { name: /Skip/ }));
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    await answers("And to two.");
    vi.mocked(api.saveTurns).mockRejectedValueOnce(new Error("offline"));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Try again/ })); // its save failed: nothing is scored yet
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({
      q1: "Half an answer to one.",
      q2: "And to two.",
    });
  });

  it("words not submitted don't replace an answer given in another tab meanwhile", async () => {
    const { api } = await renderCall();
    await answers("Hm, or");
    const of = { question_id: "q1", attempt_id: crypto.randomUUID() };
    await api.saveTurns("s1", [
      { speaker: "interviewer", content: askedText(CALL_QUESTIONS[0]), ...of, kind: "marker" },
      { speaker: "candidate", content: "The whole answer.", ...of, kind: "line" },
    ]);
    vi.mocked(api.turns).mockRejectedValueOnce(new Error("offline"));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Try again/ })); // it couldn't tell yet
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "The whole answer." });
  });

  it("a draft longer than the server takes doesn't keep the interview from being scored", async () => {
    const { api } = await renderCall();
    await answers("The whole answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    await answers("word ".repeat(5_000));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    const saved = answersFromTurns(await api.turns("s1"), CALL_QUESTIONS);
    expect(saved.q1).toBe("The whole answer.");
    expect(saved.q2).toHaveLength(20_000);
  });

  it.each(["skipped", "on screen"])("a draft %s at the end doesn't replace a submitted answer", async (left) => {
    const { api } = await renderCall();
    await answers("The whole answer.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    await answers("Hm, or");
    if (left === "skipped") {
      await userEvent.click(screen.getByRole("button", { name: /^Skip/ }));
      await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    }
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(api.complete).toHaveBeenCalledWith("s1"));
    expect(answersFromTurns(await api.turns("s1"), CALL_QUESTIONS)).toEqual({ q1: "The whole answer." });
  });

  it("keeps what was heard when the page is hidden, and Unmute works on return", async () => {
    const api = fakeInterviewApi();
    const ui = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewCall sessionId="s1" voice="alloy" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(ui("visible"));
    await screen.findByRole("button", { name: /Unmute/ });
    await answers("Before leaving,");
    const old = FakeRecognition.last!;
    old.stop.mockImplementation(() => {}); // it ends later
    rerender(ui("hidden"));
    rerender(ui("visible"));
    await answers("and after.");
    act(() => old.onend?.());
    expect(old.start).toHaveBeenCalledTimes(1); // not again, beside the new one
    expect(heard()).toHaveTextContent("Before leaving, and after.");
  });

  it("words said and not submitted wait on their question for the candidate's return", async () => {
    await renderCall();
    await answers("Half an answer");
    await userEvent.click(screen.getByRole("button", { name: /Skip/ }));
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    expect(heard()).not.toBeInTheDocument();
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(heard()).toHaveTextContent("Half an answer");
    await answers("and the rest.");
    expect(heard()).toHaveTextContent("Half an answer and the rest.");
  });

  it("a recognizer that failed stays stopped when its end comes after Unmute", async () => {
    await renderCall({ recognition: FakeRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    const failed = FakeRecognition.last!;
    act(() => failed.onerror?.({ error: "network" }));
    await userEvent.click(await screen.findByRole("button", { name: /Unmute/ }));
    expect(FakeRecognition.last).not.toBe(failed);

    act(() => failed.onend?.());
    expect(failed.start).toHaveBeenCalledTimes(1);
    failed.say("Heard twice.");
    expect(screen.queryByText(/Heard twice/)).not.toBeInTheDocument();
  });

  it("a network error while dictation stops for Submit doesn't hold the answer back", async () => {
    const { api } = await renderCall({ recognition: FakeRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    const recognition = FakeRecognition.last!;
    recognition.say("My answer.");
    recognition.stop.mockImplementation(() => {
      recognition.onerror?.({ error: "network" });
      recognition.onend?.();
    });
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(api.saveTurns).toHaveBeenCalled());
    expect(vi.mocked(api.saveTurns).mock.lastCall![1].at(-1)!.content).toBe("My answer.");
  });

  it.each(["no-speech", "aborted"])("a transient %s error keeps dictating", async (error) => {
    await renderCall({ recognition: FakeRecognition });
    await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
    act(() => FakeRecognition.last!.onerror?.({ error }));

    expect(screen.getByRole("button", { name: /Mute/ })).toBeInTheDocument();
    expect(screen.getByText(/Listening/)).toBeInTheDocument();
  });

  it("End interview scores the session and shows the summary", async () => {
    const { api } = await renderCall();
    await answers("I lead with results.");
    await userEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
    await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));

    expect(api.complete).toHaveBeenCalledWith("s1");
    expect(await screen.findByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
    expect(document.querySelector(".sum-head .ring")).toHaveTextContent("74/100");
    expect(screen.getByText(/Interview complete · Mixed/)).toBeInTheDocument();
    expect(screen.getByText("I lead with results.")).toBeInTheDocument();
    expect(document.body).not.toHaveClass("in-call");
  });

  it("goes back to setup when the interview ends with no answers", async () => {
    const { api } = await renderCall();
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview"));
    expect(api.complete).not.toHaveBeenCalled();
  });

  it("offers a hint after 30 seconds without a word, and carries on when it can't be loaded", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = fakeInterviewApi({ hint: vi.fn(async () => Promise.reject(new ApiError(502, "No hint"))) });
      await renderCall({ api });
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await wait(20_000);
      fireEvent.click(screen.getByRole("button", { name: /Unmute/ }));
      FakeRecognition.last!.say("I");
      await wait(20_000);
      expect(screen.queryByRole("button", { name: "Show hint" })).not.toBeInTheDocument();
      await wait(11_000);
      fireEvent.click(screen.getByRole("button", { name: "Show hint" }));
      expect(await screen.findByText(/Couldn't load the hint/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /Submit answer/ }));
      await waitFor(() => expect(progress()).toHaveTextContent("Question 2 of 3"));
      expect(screen.queryByText(/Couldn't load the hint/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["the browser says so", "its last phrase is final", "recognition ends"])(
    "offers no hint while the student speaks, before any words come back either; speech over once %s",
    async (over) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { speaker } = await renderCall({ recognition: FakeRecognition });
        vi.setTimerTickMode("manual"); // from here only `wait` moves the clock, however slow the machine
        const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
        const hint = () => screen.queryByRole("button", { name: "Show hint" });
        await wait(100); // the question is read first: that mutes the microphone
        expect(speaker.play).toHaveBeenCalledOnce(); // and it plays in no time here
        fireEvent.click(screen.getByRole("button", { name: /Unmute/ }));
        const heard = FakeRecognition.last!;
        await wait(25_000);
        act(() => heard.onspeechstart?.());
        await wait(10_000); // past the first 30 seconds, and no words yet
        expect(hint()).not.toBeInTheDocument();
        heard.say("I would hedge", false);
        await wait(40_000); // still speaking
        expect(hint()).not.toBeInTheDocument();
        if (over === "its last phrase is final") heard.say("I would hedge");
        else act(() => (over === "recognition ends" ? heard.onend?.() : heard.onspeechend?.()));
        await wait(20_000);
        expect(hint()).not.toBeInTheDocument();
        await wait(11_000);
        expect(hint()).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  describe("while the report is written", () => {
    const turns: TurnIn[] = [
      { speaker: "candidate", content: "Saved answer.", question_id: "q1" },
      { speaker: "interviewer", kind: "point", content: "Lead with the outcome", question_id: "q1" },
    ];

    function renderWaiting() {
      let settle!: { ready: (feedback: Feedback) => void; fail: (error: Error) => void };
      const api = fakeInterviewApi({
        session: vi.fn(async () => session({ status: "completed" })),
        turns: vi.fn(async () => turns),
        complete: vi.fn(
          () =>
            new Promise<Feedback>((ready, fail) => {
              settle = { ready, fail };
            }),
        ),
      });
      render(
        <ToastProvider>
          <InterviewCall sessionId="s1" voice="alloy" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
        </ToastProvider>,
      );
      return {
        ready: () => act(async () => settle.ready(FEEDBACK)),
        fail: () => act(async () => settle.fail(new ApiError(502, "Scoring failed"))),
      };
    }
    const over = () => screen.findByRole("heading", { name: "That's the end of your interview" });

    it("says the interview is over and shows only the steps that are true", async () => {
      renderWaiting();
      expect(await over()).toHaveFocus();
      const steps = screen.getAllByRole("listitem").filter((li) => li.closest(".closing__steps"));
      expect(steps.map((li) => li.textContent?.trim())).toEqual([
        "Answers saved (done)",
        "Writing your report",
        "Report ready (not yet)",
      ]);
      expect(steps[1]).toHaveAttribute("aria-current", "step");
      expect(document.querySelector(".closing")).not.toHaveTextContent("%");
    });

    it("ending the call leads there", async () => {
      const user = userEvent.setup();
      const api = fakeInterviewApi({ complete: vi.fn(() => new Promise<Feedback>(() => {})) });
      await api.saveTurns("s1", [turns[1]]);
      await renderCall({ api });
      await answers("My answer.");
      await user.click(screen.getByRole("button", { name: "End interview" }));
      expect(await over()).toBeInTheDocument();
      expect(screen.getByText("My answer.")).toBeVisible();
      expect(await screen.findByText("Lead with the outcome")).toBeVisible();
    });

    it("shows the questions with the answers and the points from the board", async () => {
      renderWaiting();
      await over();
      const rows = [...document.querySelectorAll("details")];
      expect(rows).toHaveLength(CALL_QUESTIONS.length);
      expect(rows[0]).toHaveAttribute("open");
      expect(rows[0]).toHaveTextContent("Saved answer.");
      expect(rows[0]).toHaveTextContent("Lead with the outcome");
      await userEvent.click(rows[1].querySelector("summary")!);
      expect(within(rows[1]).getByText("No answer recorded.")).toBeVisible();
    });

    it("the report takes its place by itself, at the top and with focus", async () => {
      const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
      const { ready } = renderWaiting();
      await over();
      await ready();
      const steps = screen.getAllByRole("listitem").filter((li) => li.closest(".closing__steps"));
      expect(steps.map((li) => li.textContent?.trim())).toEqual([
        "Answers saved (done)",
        "Report written (done)",
        "Report ready (done)",
      ]);
      expect(screen.getByText("Your report is ready.").closest("[role=status]")).toBeInTheDocument();
      expect(await screen.findByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
      expect(screen.queryByText("That's the end of your interview")).not.toBeInTheDocument();
      // The focus moves just after the report shows.
      await waitFor(() => expect(screen.getByRole("region", { name: "Your report" })).toHaveFocus());
      expect(screen.getByRole("region", { name: "Your report" })).toHaveClass("iv-report"); // which fades in
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    });

    it("fades the report in, and not with reduced motion", () => {
      const css = readFileSync("src/app/superday.css", "utf8");
      expect(css).toMatch(/\.iv-report \{\s+animation: report-in/);
      expect(css).toMatch(/@keyframes report-in \{\s+from \{[^}]*opacity: 0;/);
      expect(css).toMatch(
        /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.iv-report,[^{]*\{\s+animation: none !important;/,
      );
    });

    it("says when it takes long", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        renderWaiting();
        const heading = await over();
        await waitFor(() => expect(heading).toHaveFocus()); // its timer runs from here
        await act(async () => vi.advanceTimersByTime(19_000));
        expect(screen.queryByText(/longer than usual/)).not.toBeInTheDocument();
        await act(async () => vi.advanceTimersByTime(2_000));
        expect(screen.getByText(/longer than usual/)).toHaveAttribute("role", "status");
      } finally {
        vi.useRealTimers();
      }
    });

    it("offers to try again when it fails, with the points still there", async () => {
      const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
      const { fail, ready } = renderWaiting();
      await over();
      await fail();
      // Said where the student is taken, however far down the answers they were.
      expect(screen.getByRole("alert").closest(".iv-unscored")).toHaveFocus();
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
      expect(screen.getByText("Lead with the outcome")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Try scoring again" }));
      expect(await over()).toBeInTheDocument();
      await ready();
      expect(await screen.findByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
    });
  });

  describe("when the interview can't be scored", () => {
    const savedTurns = async () => [
      { speaker: "interviewer" as const, content: "Tell me about yourself.", question_id: "q1" },
      { speaker: "candidate" as const, content: "Saved answer.", question_id: "q1" },
    ];

    function renderFailed(
      complete: InterviewApi["complete"],
      { questions = CALL_QUESTIONS, ...more }: Partial<InterviewApi> & { questions?: typeof CALL_QUESTIONS } = {},
    ) {
      const api = fakeInterviewApi({
        complete: vi.fn(complete),
        session: vi.fn(async () => session({ status: "failed", questions })),
        turns: vi.fn(savedTurns),
        ...more,
      });
      render(
        <ToastProvider>
          <InterviewCall sessionId="s1" voice="alloy" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
        </ToastProvider>,
      );
      return api;
    }
    const keyLink = () => screen.queryByRole("link", { name: "Enter your OpenAI key" });

    it("a passing failure offers to score it again, and a retry that works shows the report", async () => {
      const failures = [new ApiError(502, "Scoring failed")];
      const api = renderFailed(async () => {
        const failure = failures.pop();
        if (failure) throw failure;
        return FEEDBACK;
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "We couldn't score your interview just now. Try again in a moment. Your answers are saved.",
      );
      expect(keyLink()).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Try scoring again" }));
      expect(await screen.findByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
      expect(api.complete).toHaveBeenCalledTimes(2);
    });

    it("shows the interview's questions and the saved answers", async () => {
      renderFailed(async () => Promise.reject(new ApiError(502, "Scoring failed")));
      await screen.findByRole("alert");
      const rows = [...document.querySelectorAll("details")];
      expect(rows).toHaveLength(CALL_QUESTIONS.length);
      expect(rows[0]).toHaveTextContent("Tell me about yourself.");
      expect(rows[0]).toHaveTextContent("Saved answer.");
      expect(rows[0]).toHaveAttribute("open");
      expect(rows[1]).toHaveTextContent("No answer recorded.");
    });

    it("shows a titled question in full beside its answer", async () => {
      const [first, ...rest] = CALL_QUESTIONS;
      const questions = [{ ...first, title: "Your story" }, ...rest];
      renderFailed(async () => Promise.reject(new ApiError(502, "Scoring failed")), { questions });
      await screen.findByRole("alert");
      expect(screen.getByText("Your story")).toBeVisible();
      expect(screen.getByText(first.prompt)).toBeVisible();
      expect(screen.getByText("Saved answer.")).toBeVisible();
    });

    it("a rejected key says so and links to where it is entered", async () => {
      renderFailed(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")));
      expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept your key");
      expect(keyLink()).toHaveAttribute("href", "/interview?return=s1&voice=alloy#openai-key");
      act(() => clearOpenAIKey()); // removed there, not replaced
      expect(keyLink()).toBeInTheDocument();
      // Back here with another key: only scoring it again is left to do.
      act(() => saveOpenAIKey("sk-replaced"));
      expect(keyLink()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try scoring again" })).toBeInTheDocument();
    });

    it("a key replaced while scoring isn't the one that was rejected", async () => {
      saveOpenAIKey("sk-old");
      let reject!: (error: Error) => void;
      const api = renderFailed(() => new Promise((_, no) => (reject = no)));
      await waitFor(() => expect(api.complete).toHaveBeenCalledTimes(1));
      act(() => saveOpenAIKey("sk-new"));
      await act(async () => reject(new ApiError(424, "OpenAI didn't accept this API key")));
      expect(await screen.findByRole("alert")).toHaveTextContent("couldn't score your interview just now");
      expect(keyLink()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try scoring again" })).toBeInTheDocument();
    });

    it("so does a missing key", async () => {
      clearOpenAIKey();
      renderFailed(async () => Promise.reject(new ApiError(503, "Scoring is not configured")));
      expect(await screen.findByRole("alert")).toHaveTextContent("there is none");
      expect(keyLink()).toBeInTheDocument();
    });

    describe("with a key our server keeps", () => {
      const keeps = (saved_at: string) => ({ can_save: true, saved: { last_four: "9xYz", saved_at, usable: true } });
      afterEach(() => setKeyStorage(null));

      const OLD = keeps("2026-12-01T10:00:00Z");
      const NONE = { can_save: true, saved: null };

      it("a rejected one is gone, and Try again is left once another is saved", async () => {
        clearOpenAIKey();
        setKeyStorage(OLD);
        renderFailed(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")), {
          keyStorage: async () => NONE,
        });
        expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept your key");
        expect(keyLink()).toBeInTheDocument();
        act(() => setKeyStorage(keeps("2026-12-22T10:00:00Z")));
        expect(keyLink()).not.toBeInTheDocument();
      });

      it("one saved while the old one was being rejected stays", async () => {
        clearOpenAIKey();
        setKeyStorage(OLD);
        renderFailed(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")), {
          keyStorage: async () => keeps("2026-12-22T10:00:00Z"),
        });
        expect(await screen.findByRole("alert")).toHaveTextContent("couldn't score your interview just now");
        expect(keyLink()).not.toBeInTheDocument();
      });

      it("an answer from before a deletion doesn't bring the key back", async () => {
        clearOpenAIKey();
        let answer!: (now: KeyStorage) => void;
        await renderCall({
          api: fakeInterviewApi({ keyStorage: () => new Promise((resolve) => (answer = resolve)) }),
        });
        act(() => setKeyStorage(OLD)); // the setup page knows it already
        act(() => savedKeyIs(null)); // and deletes it
        await act(async () => answer(OLD));
        expect(readKeyStorage()).toEqual(NONE);
      });

      it("an answer doesn't replace that of a later question", async () => {
        clearOpenAIKey();
        const answers: ((now: KeyStorage) => void)[] = [];
        renderFailed(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")), {
          keyStorage: () => new Promise((resolve) => answers.push(resolve)),
        });
        await waitFor(() => expect(answers).toHaveLength(2)); // on opening, and once it was rejected
        await act(async () => answers[1](NONE));
        await act(async () => answers[0](OLD));
        expect(readKeyStorage()).toEqual(NONE);
        expect(keyLink()).toBeInTheDocument();
      });

      it("a rejection is told at once, before our server says what it keeps now", async () => {
        clearOpenAIKey();
        setKeyStorage(OLD);
        renderFailed(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")), {
          keyStorage: () => new Promise(() => {}),
        });
        expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept your key");
        expect(keyLink()).toBeInTheDocument();
      });

      it.each([
        ["can't be asked", async () => Promise.reject(new Error("offline"))],
        ["doesn't answer", () => new Promise<never>(() => {})],
      ])("a 503 is a passing failure while our server %s about the key", async (_, keyStorage) => {
        clearOpenAIKey();
        renderFailed(async () => Promise.reject(new ApiError(503, "Busy")), { keyStorage });
        expect(await screen.findByRole("alert", {}, { timeout: 4_500 })).toHaveTextContent(
          "couldn't score your interview just now",
        );
        expect(keyLink()).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Try scoring again" })).toBeInTheDocument();
      });

      it("one deleted since is asked for again", async () => {
        clearOpenAIKey();
        setKeyStorage(OLD);
        renderFailed(async () => Promise.reject(new ApiError(503, "Scoring is not configured")), {
          keyStorage: async () => NONE,
        });
        expect(await screen.findByRole("alert")).toHaveTextContent("there is none");
        expect(keyLink()).toBeInTheDocument();
      });

      it("a 503 is a passing failure", async () => {
        clearOpenAIKey();
        setKeyStorage(OLD);
        renderFailed(async () => Promise.reject(new ApiError(503, "Busy")), { keyStorage: async () => OLD });
        expect(await screen.findByRole("alert")).toHaveTextContent("couldn't score your interview just now");
        expect(keyLink()).not.toBeInTheDocument();
      });

      it("an interview opened directly learns of it", async () => {
        clearOpenAIKey();
        const api = fakeInterviewApi({
          keyStorage: vi.fn(async () => keeps("2026-12-01T10:00:00Z")),
          session: vi.fn(async () => session({ status: "failed" })),
          complete: vi.fn(async () => Promise.reject(new ApiError(503, "Busy"))),
        });
        render(
          <ToastProvider>
            <InterviewCall sessionId="s1" voice="alloy" api={api} speaker={fakeSpeaker()} recognition={null} />
          </ToastProvider>,
        );
        expect(await screen.findByRole("alert")).toHaveTextContent("couldn't score your interview just now");
      });
    });

    it("a key removed while scoring is asked for: trying again without one can't work", async () => {
      saveOpenAIKey("sk-student");
      let reject!: (error: Error) => void;
      const api = renderFailed(() => new Promise((_, no) => (reject = no)));
      await waitFor(() => expect(api.complete).toHaveBeenCalledTimes(1));
      act(() => clearOpenAIKey());
      await act(async () => reject(new ApiError(503, "Busy")));
      expect(await screen.findByRole("alert")).toHaveTextContent("there is none");
      expect(keyLink()).toBeInTheDocument();
    });

    it("a 503 with a key is a passing failure", async () => {
      saveOpenAIKey("sk-student");
      renderFailed(async () => Promise.reject(new ApiError(503, "Busy")));
      expect(await screen.findByRole("alert")).toHaveTextContent("couldn't score your interview just now");
      expect(keyLink()).not.toBeInTheDocument();
    });

    it("spaces its buttons, wrapping on narrow screens", async () => {
      const style = document.createElement("style");
      style.textContent = readFileSync("src/app/superday.css", "utf8"); // all of it: nothing may override the row
      document.head.append(style);
      renderFailed(async () => Promise.reject(new ApiError(502, "Scoring failed")));
      const alert = await screen.findByRole("alert");
      const row = alert.querySelector(".btns")!;
      const { display, gap, flexWrap } = getComputedStyle(row);
      expect({ display, gap, flexWrap }).toEqual({ display: "flex", gap: "10px", flexWrap: "wrap" });
      // The same at every width: no breakpoint changes the row.
      const breakpoints = [...style.sheet!.cssRules].filter((rule) => rule instanceof CSSMediaRule);
      expect(breakpoints.length).toBeGreaterThan(0);
      const inside = breakpoints.flatMap((rule) => [...rule.cssRules] as CSSStyleRule[]);
      const forRow = inside.filter((rule) => rule.selectorText && row.matches(rule.selectorText));
      const layout = /display|gap|flex|margin|width/;
      expect(forRow.map((rule) => rule.cssText).filter((text) => layout.test(text))).toEqual([]);
      style.remove();
    });
  });

  it("shows the summary of a scored interview with the saved answers", async () => {
    const api = fakeInterviewApi({
      session: vi.fn(async () => session({ status: "scored" })),
      turns: vi.fn(async () => [
        { speaker: "interviewer" as const, content: "Tell me about yourself.", question_id: "q1" },
        { speaker: "candidate" as const, content: "Saved answer.", question_id: "q1" },
      ]),
    });
    render(
      <ToastProvider>
        <InterviewCall sessionId="s1" voice="alloy" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
      </ToastProvider>,
    );
    expect(await screen.findByText("Saved answer.")).toBeInTheDocument();
    expect(api.feedback).toHaveBeenCalledWith("s1");
    expect(api.complete).not.toHaveBeenCalled();
  });

  it("Same questions goes to the setup page in a browser that can't record", async () => {
    const api = fakeInterviewApi({ session: vi.fn(async () => session({ status: "scored" })) });
    render(
      <ToastProvider>
        <InterviewCall sessionId="s1" voice="sage" api={api} speaker={fakeSpeaker()} recognition={null} />
      </ToastProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Same questions/ }));
    expect(router.push).toHaveBeenCalledWith("/interview");
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("Same questions starts a new session with the same set", async () => {
    const api = fakeInterviewApi({ session: vi.fn(async () => session({ status: "scored" })) });
    render(
      <ToastProvider>
        <InterviewCall sessionId="s1" voice="sage" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
      </ToastProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Same questions/ }));
    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-mixed", questionIds: ["q1", "q2", "q5"] });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=sage&interviewer=standard"));
  });

  it.each([
    ["mini", "standard"],
    ["standard", "mini"],
  ] as const)("Same questions after a %s interview keeps it, though %s was chosen last", async (its, last) => {
    localStorage.setItem("superday.interviewer", last);
    try {
      const api = fakeInterviewApi({ session: vi.fn(async () => session({ status: "scored" })) });
      render(
        <ToastProvider>
          <InterviewCall sessionId="s1" voice="sage" interviewer={its} api={api} recognition={FakeRecognition} />
        </ToastProvider>,
      );
      await userEvent.click(await screen.findByRole("button", { name: /Same questions/ }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/interview/s-new?voice=sage&interviewer=${its}`));
    } finally {
      localStorage.removeItem("superday.interviewer");
    }
  });

  it("Same questions after an interview held here, whose link names no interviewer, keeps Standard", async () => {
    localStorage.setItem("superday.interviewer", "mini");
    try {
      const api = fakeInterviewApi();
      const [first] = (await api.session("s1")).questions;
      await api.saveTurns("s1", [{ speaker: "candidate", content: "Answer one.", question_id: first.id }]);
      await renderCall({ api });
      await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
      await userEvent.click(await screen.findByRole("button", { name: /Same questions/ }, { timeout: 3000 }));
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=coral&interviewer=standard"),
      );
    } finally {
      localStorage.removeItem("superday.interviewer");
    }
  });

  it("Same questions in a report opened without an interviewer uses the one chosen last", async () => {
    localStorage.setItem("superday.interviewer", "mini");
    try {
      const api = fakeInterviewApi({ session: vi.fn(async () => session({ status: "scored" })) });
      render(
        <ToastProvider>
          <InterviewCall sessionId="s1" voice="sage" api={api} recognition={FakeRecognition} />
        </ToastProvider>,
      );
      await userEvent.click(await screen.findByRole("button", { name: /Same questions/ }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=sage&interviewer=mini"));
    } finally {
      localStorage.removeItem("superday.interviewer");
    }
  });

  const boardTurns = (questionId: string): TurnIn[] => [
    { speaker: "interviewer", content: "Condition on the first flip", question_id: questionId, kind: "hint" },
    { speaker: "interviewer", content: "It is $3.5$", question_id: questionId, kind: "point" },
  ];

  it("the report has the points, and Practise again starts a new interview on that question with them", async () => {
    const api = fakeInterviewApi({
      session: vi.fn(async () => session({ status: "scored" })),
      turns: vi.fn(async () => boardTurns("q5")),
    });
    render(
      <ToastProvider>
        <InterviewCall sessionId="s1" voice="sage" api={api} speaker={fakeSpeaker()} recognition={FakeRecognition} />
      </ToastProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /Practise again/, hidden: true }));
    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-mixed", questionIds: ["q5"] });
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=sage&interviewer=standard&points=s1"),
    );
  });

  it("says when the report's points can't be loaded, and has them after trying again", async () => {
    const api = fakeInterviewApi();
    await renderCall({ api });
    await answers("My answer");
    await api.saveTurns("s1", boardTurns("q1"));
    const load = api.turns;
    let online = false;
    // Read once before what was said is saved, then for the report.
    let reads = 0;
    api.turns = vi.fn(async (id: string) => {
      if (++reads > 1 && !online) throw new Error("offline");
      return load(id);
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(await screen.findByText(FEEDBACK.summary)).toBeInTheDocument(); // the scores are there all the same
    expect(await screen.findByText(/points from the board couldn't be loaded/)).toBeInTheDocument();
    expect(screen.queryByText("From the board")).not.toBeInTheDocument();
    online = true;
    await userEvent.click(screen.getByRole("button", { name: "Reload board points" }));
    expect(await screen.findByText("From the board")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Practise again/ })).toBeInTheDocument();
    expect(screen.queryByText(/couldn't be loaded/)).not.toBeInTheDocument();
  });

  it("says so on the way to the report too, and when it can't be scored", async () => {
    let fail: (error: Error) => void = () => {};
    const api = fakeInterviewApi({ complete: vi.fn(() => new Promise<never>((_, reject) => (fail = reject))) });
    await renderCall({ api });
    await answers("My answer");
    await api.saveTurns("s1", boardTurns("q1"));
    const load = api.turns;
    let online = false;
    let reads = 0;
    api.turns = vi.fn(async (id: string) => {
      if (++reads > 1 && !online) throw new Error("offline");
      return load(id);
    });
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    expect(await screen.findByText(/points from the board couldn't be loaded/)).toBeInTheDocument();
    const reload = () => screen.getByRole("button", { name: "Reload board points" });
    await act(async () => fail(new Error("offline")));
    expect(screen.getByRole("heading", { name: "Not scored yet" })).toBeInTheDocument();
    expect(reload()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try scoring again" })).toBeInTheDocument(); // to score
    // And while it is scored again.
    await userEvent.click(screen.getByRole("button", { name: "Try scoring again" }));
    expect(await screen.findByRole("heading", { name: "That's the end of your interview" })).toBeInTheDocument();
    online = true;
    await userEvent.click(reload());
    expect(await screen.findByText("From the board")).toBeInTheDocument();
    expect(screen.queryByText(/couldn't be loaded/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "That's the end of your interview" })).toBeInTheDocument();
  });

  it("practising again, the points from last time start hidden and can be shown and hidden", async () => {
    const [, , q5] = CALL_QUESTIONS;
    const turns = vi.fn(async (id: string) => (id === "s-old" ? boardTurns("q5") : []));
    const api = fakeInterviewApi({ session: vi.fn(async () => session({ questions: [q5] })), turns });
    await renderCall({ api, pointsFrom: "s-old" });
    const button = await screen.findByRole("button", { name: "Show points from last time" });
    const point = () => screen.getByText("Condition on the first flip");
    expect(point()).not.toBeVisible();
    await userEvent.click(button);
    expect(point()).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Hide points from last time" }));
    expect(point()).not.toBeVisible();
  });

  it("points from last time that don't load can be tried again", async () => {
    let online = false;
    const [, , q5] = CALL_QUESTIONS;
    const turns = vi.fn(async (id: string) => {
      if (id === "s-old" && !online) throw new Error("offline");
      return id === "s-old" ? boardTurns("q5") : [];
    });
    const api = fakeInterviewApi({ session: vi.fn(async () => session({ questions: [q5] })), turns });
    await renderCall({ api, pointsFrom: "s-old" });
    await userEvent.click(await screen.findByRole("button", { name: "Show points from last time" }));
    online = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Condition on the first flip")).toBeVisible();
  });
});
