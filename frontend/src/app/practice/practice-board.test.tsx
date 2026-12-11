import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { ApiCall, Question, Track } from "@/lib/catalog";

import { PracticeBoard } from "./practice-board";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

beforeEach(() => push.mockReset());

const tracks: Track[] = [
  { id: "t1", slug: "trading", name: "Trading", kind: "role", description: "Market-making interviews." },
  { id: "t2", slug: "risk", name: "Risk", kind: "role", description: null },
];

const tradingQuestions: Question[] = [
  { id: "q1", topic: "probability", difficulty: 2, prompt: "Expected flips for two heads?" },
  { id: "q2", topic: "derivatives", difficulty: 2, prompt: "State put-call parity: $C - P = S - Ke^{-rT}$." },
  { id: "q3", topic: "probability", difficulty: 3, prompt: "Expected sum of die rolls?" },
];

const riskQuestions: Question[] = [{ id: "q9", topic: "risk", difficulty: 2, prompt: "What is VaR?" }];

/** A fake API: maps each path to data or an error. */
function fakeApi(routes: Record<string, unknown>): ApiCall & ReturnType<typeof vi.fn> {
  return vi.fn(async (path: string) => {
    if (!(path in routes)) throw new Error(`unexpected ${path}`);
    const value = routes[path];
    if (value instanceof Error) throw value;
    return value;
  }) as never;
}

const happyRoutes = {
  "/api/v1/tracks": tracks,
  "/api/v1/questions?track=trading": tradingQuestions,
  "/api/v1/questions?track=risk": riskQuestions,
};

function prompts() {
  return within(screen.getByRole("list")).getAllByRole("listitem").map((li) => li.textContent);
}

describe("PracticeBoard", () => {
  it("shows a loading state, then lists tracks from the API", async () => {
    render(<PracticeBoard api={fakeApi(happyRoutes)} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading tracks");

    const picker = await screen.findByRole("group", { name: "Track" });
    const radios = within(picker).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("value"))).toEqual(["trading", "risk"]);
    expect(within(picker).getByRole("radio", { name: /Trading/ })).toBeChecked();
    expect(within(picker).getByText("Market-making interviews.")).toBeInTheDocument();
  });

  it("shows the selected track's questions with topic and difficulty", async () => {
    render(<PracticeBoard api={fakeApi(happyRoutes)} />);
    expect(await screen.findByRole("heading", { name: "Trading questions" })).toBeInTheDocument();
    await screen.findByText("Expected flips for two heads?");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("3 questions")).toBeInTheDocument();
    const first = screen.getAllByRole("listitem")[0];
    expect(first).toHaveTextContent("Probability");
    expect(first).toHaveTextContent("Level 2 of 5");
  });

  it("renders maths in prompts with KaTeX", async () => {
    const { container } = render(<PracticeBoard api={fakeApi(happyRoutes)} />);
    await screen.findByText(/State put-call parity/);
    expect(container.querySelector(".question__prompt math")).not.toBeNull();
  });

  it("filters by topic and by difficulty", async () => {
    const user = userEvent.setup();
    render(<PracticeBoard api={fakeApi(happyRoutes)} />);
    await screen.findByText("Expected flips for two heads?");

    const topic = screen.getByRole("combobox", { name: "Topic" });
    expect(within(topic).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "All topics",
      "Probability",
      "Derivatives",
    ]);
    await user.selectOptions(topic, "probability");
    expect(prompts()).toEqual([
      expect.stringContaining("Expected flips"),
      expect.stringContaining("Expected sum"),
    ]);
    expect(screen.getByText("2 of 3 questions")).toBeInTheDocument();

    await user.selectOptions(screen.getByRole("combobox", { name: "Difficulty" }), "3");
    expect(prompts()).toEqual([expect.stringContaining("Expected sum")]);
  });

  it("shows an empty state when no questions match, and clears filters", async () => {
    const user = userEvent.setup();
    render(<PracticeBoard api={fakeApi(happyRoutes)} />);
    await screen.findByText("Expected flips for two heads?");

    await user.selectOptions(screen.getByRole("combobox", { name: "Topic" }), "derivatives");
    await user.selectOptions(screen.getByRole("combobox", { name: "Difficulty" }), "5");
    expect(screen.getByText("No questions match these filters.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("combobox", { name: "Topic" })).toHaveValue("");
  });

  it("loads another track's questions when it is picked, resetting filters", async () => {
    const user = userEvent.setup();
    const api = fakeApi(happyRoutes);
    render(<PracticeBoard api={api} />);
    await screen.findByText("Expected flips for two heads?");
    await user.selectOptions(screen.getByRole("combobox", { name: "Topic" }), "probability");

    await user.click(screen.getByRole("radio", { name: /Risk/ }));
    expect(await screen.findByText("What is VaR?")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Risk questions" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Topic" })).toHaveValue("");
    expect(api).toHaveBeenCalledWith("/api/v1/questions?track=risk");
  });

  it("shows an empty state when there are no tracks", async () => {
    render(<PracticeBoard api={fakeApi({ "/api/v1/tracks": [] })} />);
    expect(await screen.findByRole("heading", { name: "No tracks yet" })).toBeInTheDocument();
  });

  it("shows an empty state when a track has no questions", async () => {
    render(
      <PracticeBoard
        api={fakeApi({ ...happyRoutes, "/api/v1/questions?track=trading": [] })}
      />,
    );
    expect(await screen.findByText("This track has no questions yet.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("shows an error when tracks fail to load, and retries", async () => {
    const user = userEvent.setup();
    let fail = true;
    const api = vi.fn(async (path: string) => {
      if (fail) throw new ApiError(500, "boom");
      return (happyRoutes as Record<string, unknown>)[path];
    }) as never as ApiCall;
    render(<PracticeBoard api={api} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't load tracks");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("group", { name: "Track" })).toBeInTheDocument();
  });

  it("shows an error when questions fail to load", async () => {
    render(
      <PracticeBoard
        api={fakeApi({ ...happyRoutes, "/api/v1/questions?track=trading": new ApiError(502, "x") })}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't load questions");
    expect(screen.getByRole("group", { name: "Track" })).toBeInTheDocument();
  });

  it("tells a signed-out user to sign in again", async () => {
    render(
      <PracticeBoard
        api={fakeApi({ "/api/v1/tracks": new ApiError(401, "You are signed out. Sign in again to continue.") })}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign in again");
  });

  it("starts a voice interview on the selected track", async () => {
    const user = userEvent.setup();
    const api = fakeApi({ ...happyRoutes, "/api/v1/sessions": { id: "s-1" } });
    render(<PracticeBoard api={api} />);
    await user.click(await screen.findByRole("radio", { name: /Risk/ }));
    await user.click(screen.getByRole("button", { name: "Start Risk interview" }));

    expect(api).toHaveBeenCalledWith("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify({ track_id: "t2", mode: "voice" }),
    });
    expect(push).toHaveBeenCalledWith("/interview/s-1");
  });

  it("explains when an interview can't be started", async () => {
    const user = userEvent.setup();
    render(<PracticeBoard api={fakeApi({ ...happyRoutes, "/api/v1/sessions": new ApiError(500, "x") })} />);
    await user.click(await screen.findByRole("button", { name: "Start Trading interview" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't start the interview");
    expect(screen.getByRole("button", { name: "Start Trading interview" })).toBeEnabled();
  });

  it("starts a drill on a single question", async () => {
    const user = userEvent.setup();
    const api = fakeApi({ ...happyRoutes, "/api/v1/sessions": { id: "s-2" } });
    render(<PracticeBoard api={api} />);
    await screen.findByText("Expected flips for two heads?");

    const question = screen.getByText("Expected sum of die rolls?").closest("li")!;
    await user.click(within(question).getByRole("button", { name: "Practise this question" }));

    expect(api).toHaveBeenCalledWith("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify({ track_id: "t1", mode: "voice", question_ids: ["q3"] }),
    });
    expect(push).toHaveBeenCalledWith("/interview/s-2");
  });

  it("drills the filtered questions, in the order shown", async () => {
    const user = userEvent.setup();
    const api = fakeApi({ ...happyRoutes, "/api/v1/sessions": { id: "s-3" } });
    render(<PracticeBoard api={api} />);
    await screen.findByText("Expected flips for two heads?");
    expect(screen.queryByRole("button", { name: /^Drill/ })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Topic" }), "probability");
    await user.click(screen.getByRole("button", { name: "Drill these 2 questions" }));

    expect(api).toHaveBeenCalledWith("/api/v1/sessions", {
      method: "POST",
      body: JSON.stringify({ track_id: "t1", mode: "voice", question_ids: ["q1", "q3"] }),
    });
  });

  it("limits a drill to the first 5 questions and says so", async () => {
    const user = userEvent.setup();
    const many: Question[] = Array.from({ length: 7 }, (_, i) => ({
      id: `m${i}`,
      topic: "probability",
      difficulty: 2,
      prompt: `Question ${i}`,
    }));
    const api = fakeApi({
      ...happyRoutes,
      "/api/v1/questions?track=trading": many,
      "/api/v1/sessions": { id: "s-4" },
    });
    render(<PracticeBoard api={api} />);
    await screen.findByText("Question 0");

    await user.selectOptions(screen.getByRole("combobox", { name: "Difficulty" }), "2");
    await user.click(screen.getByRole("button", { name: "Drill the first 5 of these 7 questions" }));

    const body = JSON.parse((api.mock.calls.at(-1)![1] as { body: string }).body);
    expect(body.question_ids).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });

  it("shows a failed drill's error next to the button that started it", async () => {
    const user = userEvent.setup();
    render(<PracticeBoard api={fakeApi({ ...happyRoutes, "/api/v1/sessions": new ApiError(500, "x") })} />);
    await screen.findByText("Expected flips for two heads?");

    const first = screen.getByText("Expected flips for two heads?").closest("li")!;
    await user.click(within(first).getByRole("button", { name: "Practise this question" }));

    expect(await within(first).findByRole("alert")).toHaveTextContent("couldn't start the interview");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(push).not.toHaveBeenCalled();
  });
});
