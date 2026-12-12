import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import type { TurnIn } from "@/lib/interview/api";
import { CALL_QUESTIONS, FEEDBACK, GRANT, fakeInterviewApi, fakeSpeaker } from "@/test/fake-interview";
import { FakeVoice } from "@/test/fake-voice";

import { InterviewCall } from "./interview-call";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

async function renderVoiceCall({ api = fakeInterviewApi(), voice = new FakeVoice(), speaker = fakeSpeaker() } = {}) {
  render(
    <ToastProvider>
      <InterviewCall sessionId="s1" voice="cedar" api={api} speaker={speaker} recognition={null} voiceSession={voice.factory} />
    </ToastProvider>,
  );
  await screen.findByRole("region", { name: "Mock interview" });
  return { api, voice, speaker };
}

/** Connected: the app has told the agent the candidate is ready. */
async function connected(args?: Parameters<typeof renderVoiceCall>[0]) {
  const setup = await renderVoiceCall(args);
  await waitFor(() => expect(setup.voice.session.say).toHaveBeenCalled());
  return setup;
}

const rail = () => screen.getByRole("list", { name: "Questions" });
const progress = () => screen.getByText(/^Question \d of \d$/);
const lastSaid = (voice: FakeVoice) => voice.session.say.mock.lastCall?.[0] ?? "";

describe("the voice-agent interview", () => {
  beforeEach(() => {
    Object.values(router).forEach((fn) => fn.mockReset());
    document.body.className = "";
  });

  it("mints a secret in the chosen voice, connects, and has the agent open with question 1", async () => {
    const { api, voice } = await connected();
    expect(api.voiceAgent).toHaveBeenCalledWith("s1", "cedar");
    expect(voice.grant).toBe(GRANT);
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

  it("captions the candidate's answer, with live drafts and fillers marked", async () => {
    const { voice } = await connected();
    let id = "";
    act(() => {
      id = voice.candidateStarts();
      voice.events.candidateDraft?.("I would um");
    });
    expect(screen.getByLabelText("Your answer so far")).toHaveTextContent("I would um");
    act(() => {
      voice.events.candidateDraft?.("");
      voice.transcribed(id, "I would um lead with the result.");
    });
    const caption = screen.getByLabelText("Your answer so far");
    expect(caption).toHaveTextContent("I would um lead with the result.");
    expect(within(caption).getByText("um").tagName).toBe("MARK");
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
    expect(first).toHaveTextContent("I led a team of four");
    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith("s1", [
        { speaker: "interviewer", content: CALL_QUESTIONS[0].prompt, question_id: "q1" },
        { speaker: "interviewer", content: "Hi. Tell me about a time you led a team.", question_id: "q1" },
        { speaker: "candidate", content: "I led a team of four on a trading project.", question_id: "q1" },
      ]),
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
    expect(api.saveTurns).not.toHaveBeenCalledWith("s1", expect.arrayContaining([expect.objectContaining({ speaker: "candidate" })]));

    act(() => voice.transcribed(late, "So the answer is the median."));

    await waitFor(() =>
      expect(api.saveTurns).toHaveBeenCalledWith(
        "s1",
        expect.arrayContaining([{ speaker: "candidate", content: "So the answer is the median.", question_id: "q1" }]),
      ),
    );
    // Not shown as an answer to the new question.
    expect(screen.queryByLabelText("Your answer so far")).not.toBeInTheDocument();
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

    act(() => voice.agentSays("That's all the questions, thanks for your time."));
    expect(voice.session.close).not.toHaveBeenCalled(); // still speaking
    act(() => voice.agentStops());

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

  it("ends early when the agent calls end_interview after the candidate confirms", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("I'd like to stop here."));
    let result = "";
    await act(async () => {
      result = await voice.handlers.endInterview();
    });
    expect(result).toContain("at the candidate's request");
    act(() => {
      voice.agentSays("No problem, thanks for your time.");
      voice.agentStops();
    });
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
  });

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

  it("picking a question in the list tells the agent to ask it", async () => {
    const { voice } = await connected();
    await userEvent.click(within(rail()).getAllByRole("button")[2]);
    expect(voice.session.interrupt).toHaveBeenCalled();
    expect(lastSaid(voice)).toContain(`picked question 3 of 3 on screen. Read it now, as written: «${CALL_QUESTIONS[2].prompt}»`);
    expect(progress()).toHaveTextContent("Question 3 of 3");
  });

  it("going back to an answered question asks it again, and the new answer replaces the old", async () => {
    const { voice } = await connected();
    act(() => voice.candidateSays("First try."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    await userEvent.click(within(rail()).getAllByRole("button")[0]);
    expect(lastSaid(voice)).toContain("to answer it again");
    act(() => voice.candidateSays("Second try."));
    expect(screen.getByLabelText("Your answer so far")).toHaveTextContent(/^Second try\.$/);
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

  it("sends a typed answer as the candidate's turn", async () => {
    const { voice } = await connected();
    await userEvent.click(screen.getByRole("button", { name: /Type instead/ }));
    await userEvent.type(screen.getByRole("textbox", { name: "Type your answer" }), "It is $3.5$");
    await userEvent.click(screen.getByRole("button", { name: /Send answer/ }));
    expect(voice.session.sendText).toHaveBeenCalledWith("It is $3.5$");
    expect(screen.getByLabelText("Your answer so far")).toHaveTextContent("It is $3.5$");
  });

  it("End interview stops the call and scores what was said", async () => {
    const { api, voice } = await connected();
    act(() => voice.candidateSays("A partial answer."));
    await userEvent.click(screen.getByRole("button", { name: /End interview/ }));
    await waitFor(() => expect(voice.session.close).toHaveBeenCalled());
    await waitFor(() => expect(api.complete).toHaveBeenCalled());
    expect(api.saveTurns).toHaveBeenCalledWith(
      "s1",
      expect.arrayContaining([{ speaker: "candidate", content: "A partial answer.", question_id: "q1" }]),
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
    expect(await screen.findByText(/couldn't start\. Switched to read-aloud mode/)).toBeInTheDocument();
    await waitFor(() => expect(speaker.play).toHaveBeenCalled());
    expect(api.speech).toHaveBeenCalledWith("s1", "q1", "cedar", "first");
  });

  it("falls back when the microphone or connection is refused", async () => {
    const voice = new FakeVoice();
    voice.connectError = new Error("Permission denied");
    await renderVoiceCall({ voice });
    expect(await screen.findByText(/Switched to read-aloud mode/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your answer" })).toBeInTheDocument();
  });

  it("carries on in read-aloud mode at the same question when the connection drops", async () => {
    const { api, voice, speaker } = await connected();
    act(() => voice.candidateSays("Answer one."));
    await act(async () => {
      await voice.handlers.nextQuestion("answered");
    });
    act(() => voice.events.disconnected?.());

    expect(await screen.findByText(/connection dropped\. Switched to read-aloud mode/)).toBeInTheDocument();
    expect(progress()).toHaveTextContent("Question 2 of 3");
    expect(within(within(rail()).getAllByRole("button")[0]).getByRole("img", { name: "Answered" })).toBeInTheDocument();
    await waitFor(() => expect(api.speech).toHaveBeenCalledWith("s1", "q2", "cedar", "none"));
    expect(speaker.play).toHaveBeenCalled();
  });
});
