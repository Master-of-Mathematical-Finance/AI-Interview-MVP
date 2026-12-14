import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { fakeInterviewApi } from "@/test/fake-interview";

import { InterviewSetup } from "./interview-setup";

const router = { push: vi.fn(), replace: vi.fn() };
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => search,
}));

async function renderSetup(api = fakeInterviewApi()) {
  render(
    <ToastProvider>
      <InterviewSetup api={api} />
    </ToastProvider>,
  );
  await screen.findByText(/About/);
  return api;
}

const topics = () => screen.getByRole("radiogroup", { name: "What do you want to practise?" });
const count = () => screen.getByRole("spinbutton", { name: "Number of questions" });

describe("InterviewSetup", () => {
  beforeEach(() => {
    search = new URLSearchParams();
    Object.values(router).forEach((fn) => fn.mockReset());
  });

  it("shows Mixed and every topic with its question count", async () => {
    await renderSetup();
    const options = within(topics()).getAllByRole("radio");
    expect(options.map((o) => o.querySelector(".topic-opt__name")?.textContent)).toEqual([
      "Mixed",
      "Behavioural",
      "Markets",
      "Finance",
      "Investments & Portfolio",
      "Quant",
      "Coding",
      "Brain teasers",
    ]);
    expect(within(topics()).getByRole("radio", { name: /Mixed/ })).toHaveAttribute("aria-checked", "true");
    expect(within(topics()).getByRole("radio", { name: /Quant/ })).toHaveTextContent("9");
  });

  it("offers Start again when the setup view comes back after a start", async () => {
    // Next.js keeps a route's state while it is hidden (Activity) and shows it again on return.
    const api = fakeInterviewApi();
    const view = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewSetup api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(view("visible"));
    await screen.findByText(/About/);
    await userEvent.click(screen.getByRole("button", { name: /Start interview/ }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: /Starting/ })).toBeDisabled();

    rerender(view("hidden"));
    rerender(view("visible"));
    expect(await screen.findByRole("button", { name: /Start interview/ })).toBeEnabled();
  });

  it("creates a session with the chosen track and question count, then opens the call", async () => {
    const api = await renderSetup();
    await userEvent.click(within(topics()).getByRole("radio", { name: /Quant/ }));
    await userEvent.click(screen.getByRole("button", { name: "5" }));
    await userEvent.click(screen.getByRole("button", { name: "More questions" }));
    expect(count()).toHaveValue(6);
    await userEvent.click(screen.getByRole("combobox", { name: "Interviewer voice" }));
    await userEvent.click(screen.getByRole("option", { name: "Coral" }));

    await userEvent.click(screen.getByRole("button", { name: /Start interview/ }));

    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-quant", questionCount: 6 });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=coral"));
  });

  it("offers all 10 realtime voices, with Marin as the recommended default", async () => {
    const api = await renderSetup();
    const picker = screen.getByRole("combobox", { name: "Interviewer voice" });
    expect(picker).toHaveTextContent("Marin (recommended)");
    await userEvent.click(picker);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Marin (recommended)",
      "Cedar (recommended)",
      "Alloy",
      "Ash",
      "Ballad",
      "Coral",
      "Echo",
      "Sage",
      "Shimmer",
      "Verse",
    ]);
    await userEvent.click(screen.getByRole("option", { name: "Cedar (recommended)" }));
    await userEvent.click(screen.getByRole("button", { name: /Start interview/ }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=cedar"));
    expect(api.createSession).toHaveBeenCalled();
  });

  it("caps the count at the topic's size and at 20", async () => {
    await renderSetup();
    await userEvent.clear(count());
    await userEvent.type(count(), "50{Enter}");
    expect(count()).toHaveValue(20);

    await userEvent.click(within(topics()).getByRole("radio", { name: /Brain teasers/ }));
    expect(count()).toHaveValue(2);
    expect(screen.getByRole("button", { name: "3" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "More questions" })).toBeDisabled();
  });

  it("estimates the time and says when typing replaces voice", async () => {
    await renderSetup();
    expect(screen.getByText(/About/)).toHaveTextContent("About 8 minutes");
    // jsdom has no speech recognition.
    expect(screen.getByText(/so you'll type instead/)).toBeInTheDocument();
  });

  it("lists recent interviews, newest first", async () => {
    const api = fakeInterviewApi({
      progress: vi.fn(async () => ({
        sessions: [
          {
            session_id: "a",
            track_name: "Quant",
            started_at: "2026-12-01T10:00:00Z",
            overall_score: 6.2,
            topic_scores: {},
            question_count: 5,
            answered_count: 4,
          },
          {
            session_id: "b",
            track_name: "Mixed",
            started_at: "2026-12-10T10:00:00Z",
            overall_score: 8.1,
            topic_scores: {},
            question_count: 1,
            answered_count: 1,
          },
        ],
        topics: [],
      })),
    });
    await renderSetup(api);
    const items = within(await screen.findByRole("region", { name: "Recent interviews" })).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual(["8.1MixedDec 10 · 1 question", "6.2QuantDec 1 · 4 questions"]);
  });

  it("starts a one-question interview for ?practise=<id>", async () => {
    search = new URLSearchParams("practise=q2");
    const api = fakeInterviewApi();
    render(
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>,
    );
    expect(screen.getByText("Starting your interview…")).toBeInTheDocument();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-quant", questionIds: ["q2"] });
  });

  it("shows an error and the setup when the practise question can't be used", async () => {
    search = new URLSearchParams("practise=missing");
    const api = fakeInterviewApi();
    render(
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>,
    );
    expect(await screen.findByText("That question isn't available for a mock interview.")).toBeInTheDocument();
    expect(router.replace).toHaveBeenCalledWith("/interview");
    expect(api.createSession).not.toHaveBeenCalled();
  });
});
