import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import type { Feedback } from "@/lib/results";

import { FeedbackView } from "./feedback-view";

const FEEDBACK: Feedback = {
  session_id: "s-1",
  overall_score: 7.5,
  summary: "Solid recursion, slow to start.",
  question_scores: [
    { question_id: "q1", topic: "probability", score: 8, strengths: "Clear states", improvements: "Faster setup" },
    { question_id: "q2", topic: "derivatives", score: 6.5, strengths: "Right parity", improvements: "Name the arbitrage" },
  ],
  next_steps: ["Drill Markov chain set-ups", "Review put-call parity arbitrage"],
  model: "gpt-5.5",
  created_at: "2026-12-11T10:00:00Z",
};

const TURNS = [
  { speaker: "interviewer", content: "Two heads in a row?", question_id: null },
  { speaker: "candidate", content: "Six flips.", question_id: null },
];

const notReady = () => new ApiError(404, "Feedback is not ready");
const session = (status: string) => ({ id: "s-1", status });

type Route = unknown | (() => unknown);

function fakeApi(routes: Record<string, Route>) {
  return vi.fn(async (path: string, init?: { method?: string }) => {
    const key = init?.method === "POST" ? `POST ${path}` : path;
    const entry = routes[key];
    const value = typeof entry === "function" ? (entry as () => unknown)() : entry;
    if (value === undefined) throw new Error(`unexpected ${key}`);
    if (value instanceof Error) throw value;
    return value;
  }) as never as ApiCall & ReturnType<typeof vi.fn>;
}

const B = "/api/v1/sessions/s-1";

describe("FeedbackView", () => {
  it("shows the overall score, per-question scores, summary, next steps and transcript", async () => {
    render(<FeedbackView sessionId="s-1" api={fakeApi({ [`${B}/feedback`]: FEEDBACK, [`${B}/turns`]: TURNS })} />);

    expect(await screen.findByText("7.5")).toBeInTheDocument();
    expect(screen.getByText("Solid recursion, slow to start.")).toBeInTheDocument();

    const questions = within(screen.getByRole("region", { name: "Question by question" })).getAllByRole("listitem");
    expect(questions).toHaveLength(2);
    expect(questions[0]).toHaveTextContent("Probability");
    expect(questions[0]).toHaveTextContent("8.0 / 10");
    expect(questions[1]).toHaveTextContent("Name the arbitrage");

    const steps = within(screen.getByRole("region", { name: "Next steps" })).getAllByRole("listitem");
    expect(steps.map((s) => s.textContent)).toEqual(FEEDBACK.next_steps);

    expect(screen.getByText(/Transcript/)).toBeInTheDocument();
    expect(screen.getByText("(2 turns)")).toBeInTheDocument();
    expect(screen.getByText("Six flips.")).toBeInTheDocument();
  });

  it("waits while scoring is pending, then shows the feedback", async () => {
    let ready = false;
    const api = fakeApi({
      [`${B}/feedback`]: () => (ready ? FEEDBACK : notReady()),
      [B]: session("completed"),
      [`${B}/turns`]: TURNS,
    });
    render(<FeedbackView sessionId="s-1" api={api} pollMs={20} />);

    expect(await screen.findByRole("heading", { name: "Scoring your interview" })).toBeInTheDocument();
    ready = true;
    expect(await screen.findByText("7.5")).toBeInTheDocument();
  });

  it("offers a retry when scoring is still pending after several checks", async () => {
    const api = fakeApi({ [`${B}/feedback`]: notReady, [B]: session("completed") });
    render(<FeedbackView sessionId="s-1" api={api} pollMs={5} maxPolls={2} />);
    expect(await screen.findByText(/taking longer than expected/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry scoring" })).toBeInTheDocument();
  });

  it("retries failed scoring and shows the result", async () => {
    const user = userEvent.setup();
    const api = fakeApi({
      [`${B}/feedback`]: notReady,
      [B]: session("failed"),
      [`POST ${B}/complete`]: FEEDBACK,
      [`${B}/turns`]: TURNS,
    });
    render(<FeedbackView sessionId="s-1" api={api} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Scoring didn't finish");
    await user.click(screen.getByRole("button", { name: "Retry scoring" }));

    expect(await screen.findByText("7.5")).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith(`${B}/complete`, { method: "POST" });
  });

  it("explains when a retry fails again or scoring is switched off", async () => {
    const user = userEvent.setup();
    let failure: ApiError = new ApiError(502, "x");
    const api = fakeApi({
      [`${B}/feedback`]: notReady,
      [B]: session("failed"),
      [`POST ${B}/complete`]: () => failure,
    });
    render(<FeedbackView sessionId="s-1" api={api} />);

    await user.click(await screen.findByRole("button", { name: "Retry scoring" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Scoring failed again");

    failure = new ApiError(503, "x");
    await user.click(screen.getByRole("button", { name: "Retry scoring" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("isn't switched on");
  });

  it("sends an unfinished interview back to the interview", async () => {
    render(<FeedbackView sessionId="s-1" api={fakeApi({ [`${B}/feedback`]: notReady, [B]: session("active") })} />);
    expect(await screen.findByRole("link", { name: "Back to the interview" })).toHaveAttribute("href", "/interview/s-1");
  });

  it("explains a missing interview and a network error", async () => {
    const { unmount } = render(
      <FeedbackView sessionId="s-1" api={fakeApi({ [`${B}/feedback`]: notReady, [B]: new ApiError(404, "x") })} />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("doesn't exist");
    unmount();

    render(<FeedbackView sessionId="s-1" api={fakeApi({ [`${B}/feedback`]: new Error("offline") })} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't load your feedback");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
