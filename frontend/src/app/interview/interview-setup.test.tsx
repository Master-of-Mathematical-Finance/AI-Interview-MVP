import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { clearOpenAIKey, keepOpenAIKeyFor, readOpenAIKey, saveOpenAIKey } from "@/lib/openai-key";
import type { InterviewApi, KeyStatus } from "@/lib/interview/api";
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
    keepOpenAIKeyFor("ada-1");
    saveOpenAIKey("sk-saved");
    vi.stubGlobal("SpeechRecognition", class {}); // jsdom has none
  });
  afterEach(() => vi.unstubAllGlobals());

  const keyField = () => screen.getByLabelText("Your OpenAI key");
  const pressStart = () => userEvent.click(screen.getByRole("button", { name: /Start interview/ }));

  it("asks for a key when there is none, and starts nothing", async () => {
    clearOpenAIKey();
    const api = await renderSetup();
    expect(keyField()).toHaveValue("");
    expect(keyField()).toHaveAttribute("type", "password"); // masked
    expect(screen.getByText(/OpenAI bills you/)).toHaveTextContent(
      "It runs the interviewer's voice, the transcript and the scoring",
    );
    await pressStart();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your OpenAI key to start");
    expect(keyField()).toHaveFocus();
    expect(keyField()).toHaveAccessibleDescription(/Enter your OpenAI key to start/);
    expect(api.checkKey).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("says when OpenAI rejects the key, without starting, and takes another", async () => {
    clearOpenAIKey();
    const api = fakeInterviewApi({ checkKey: vi.fn(async (key) => (key === "sk-bad" ? "rejected" : "valid")) });
    await renderSetup(api);
    await userEvent.type(keyField(), "sk-bad");
    await pressStart();
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
    expect(keyField()).toBeInvalid();
    expect(api.createSession).not.toHaveBeenCalled();
    expect(readOpenAIKey()).toBeNull();

    await userEvent.clear(keyField());
    await userEvent.type(keyField(), "sk-good");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await pressStart();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
  });

  it("checks a valid key before it creates the session, and keeps it for this tab only", async () => {
    clearOpenAIKey();
    const api = await renderSetup();
    await userEvent.type(keyField(), " sk-good ");
    await pressStart();
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(api.checkKey).toHaveBeenCalledWith("sk-good");
    const order = (fn: unknown) => vi.mocked(fn as () => void).mock.invocationCallOrder[0];
    expect(order(api.checkKey)).toBeLessThan(order(api.createSession));
    expect(Object.values({ ...sessionStorage })).toContain("sk-good");
    expect(JSON.stringify({ ...localStorage }) + document.cookie).not.toContain("sk-good");
  });

  it("a saved key is checked again, and dropped if it is rejected by then", async () => {
    const api = await renderSetup(fakeInterviewApi({ checkKey: vi.fn(async () => "rejected" as const) }));
    expect(keyField()).toHaveValue("sk-saved");
    await pressStart();
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
    expect(readOpenAIKey()).toBeNull();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("says when the key couldn't be checked, and starts only if the student tries again", async () => {
    clearOpenAIKey();
    const api = await renderSetup(fakeInterviewApi({ checkKey: vi.fn(async () => "unknown" as const) }));
    await userEvent.type(keyField(), "sk-restricted");
    await pressStart();
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI couldn't check this key");
    expect(api.createSession).not.toHaveBeenCalled();
    expect(readOpenAIKey()).toBeNull();
    // Another key is a new question.
    await userEvent.type(keyField(), "-2");
    await pressStart();
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI couldn't check this key");
    expect(api.createSession).not.toHaveBeenCalled();

    await pressStart();
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(api.createSession).toHaveBeenCalled();
  });

  it("asks again about a key OpenAI couldn't check, however it went in between", async () => {
    const checkKey = vi.fn<() => Promise<KeyStatus>>(async () => "unknown");
    const api = fakeInterviewApi({ checkKey, createSession: vi.fn(async () => Promise.reject(new Error("down"))) });
    await renderSetup(api);
    const asked = () => waitFor(() => expect(keyField()).toHaveAccessibleDescription(/couldn't check this key/));
    await pressStart();
    await asked();
    expect(api.createSession).not.toHaveBeenCalled();
    checkKey.mockResolvedValueOnce("valid");
    await pressStart();
    await waitFor(() => expect(api.createSession).toHaveBeenCalledTimes(1));
    await pressStart();
    await asked();
    await pressStart(); // told, and tries again
    await waitFor(() => expect(api.createSession).toHaveBeenCalledTimes(2));
    await pressStart(); // that was for one attempt
    await asked();
    expect(api.createSession).toHaveBeenCalledTimes(2);
  });

  it("an attempt left behind while the key is checked starts nothing when it is answered", async () => {
    search = new URLSearchParams("practise=q2");
    const answer: ((status: KeyStatus) => void)[] = [];
    const api = fakeInterviewApi({ checkKey: vi.fn(() => new Promise<KeyStatus>((resolve) => answer.push(resolve))) });
    const view = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewSetup api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(view("visible"));
    await waitFor(() => expect(answer).toHaveLength(1));
    rerender(view("hidden"));
    rerender(view("visible")); // the same practise question: a new attempt
    await waitFor(() => expect(answer).toHaveLength(2));
    await act(async () => answer[0]("valid"));
    expect(api.createSession).not.toHaveBeenCalled();
    expect(screen.getByText("Starting your interview…")).toBeInTheDocument(); // the new one goes on
    await act(async () => answer[1]("valid"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
    expect(api.createSession).toHaveBeenCalledTimes(1);
  });

  it("a practise interview still being created when the page is left is the one used on return", async () => {
    search = new URLSearchParams("practise=q2");
    const made = await fakeInterviewApi().createSession({ trackId: "track-quant", questionIds: ["q2"] });
    const create: (() => void)[] = [];
    const createSession = vi.fn(() => new Promise<typeof made>((resolve) => create.push(() => resolve(made))));
    const api = fakeInterviewApi({ createSession });
    const view = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewSetup api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(view("visible"));
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1));
    // Another question in between is an interview of its own.
    const goTo = (question: string) => {
      rerender(view("hidden"));
      search = new URLSearchParams(`practise=${question}`);
      rerender(view("visible"));
    };
    goTo("q1");
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(2));
    goTo("q2");
    await waitFor(() => expect(api.checkKey).toHaveBeenCalledTimes(3));
    await act(async () => create[0]());
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
    expect(createSession).toHaveBeenCalledTimes(2);

    // Opened: practising the same question again is a new interview.
    goTo("q2");
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(3));
  });

  it("a practise question is still the one picked after the connection fails", async () => {
    search = new URLSearchParams("practise=q2");
    const checkKey = vi.fn<() => Promise<KeyStatus>>(async () => "valid");
    checkKey.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const api = fakeInterviewApi({ checkKey });
    render(
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>,
    );
    expect(await screen.findByText("One question, the one you picked")).toBeInTheDocument();
    expect(screen.getByText(/Couldn't start the interview/)).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();
    await pressStart();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-quant", questionIds: ["q2"] });
  });

  it("a practise interview being created opens nothing once its question is left for the general setup", async () => {
    search = new URLSearchParams("practise=q2");
    const made = await fakeInterviewApi().createSession({ trackId: "track-quant", questionIds: ["q2"] });
    let create!: () => void;
    const createSession = vi.fn(() => new Promise<typeof made>((resolve) => (create = () => resolve(made))));
    const api = fakeInterviewApi({ createSession });
    const view = () => (
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>
    );
    const { rerender } = render(view());
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1));
    search = new URLSearchParams(); // the page stays shown
    rerender(view());
    await act(async () => create());
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /start/i })).toBeEnabled();
  });

  describe("a practise question opened from the general setup", () => {
    const show = async (api: InterviewApi) => {
      const view = (mode: "visible" | "hidden" = "visible") => (
        <ToastProvider>
          <Activity mode={mode}>
            <InterviewSetup api={api} />
          </Activity>
        </ToastProvider>
      );
      const { rerender } = render(view());
      await screen.findByRole("radiogroup", { name: /practise/ });
      return (query: string, mode?: "visible" | "hidden") => {
        search = new URLSearchParams(query);
        rerender(view(mode));
      };
    };

    it.each(["shown", "hidden in between"])(
      "starts with the saved key, not the emptied field: page %s",
      async (how) => {
        const api = fakeInterviewApi();
        const goTo = await show(api);
        await userEvent.clear(keyField());
        if (how !== "shown") goTo("", "hidden");
        goTo("practise=q2");
        await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
        expect(api.checkKey).toHaveBeenCalledWith("sk-saved");
      },
    );

    it("says so when the question bank can't be loaded this time", async () => {
      const api = fakeInterviewApi();
      const goTo = await show(api);
      vi.mocked(api.tracks).mockRejectedValue(new Error("down"));
      goTo("practise=q2");
      expect(await screen.findByText(/Couldn't load the question bank/)).toBeInTheDocument();
      expect(screen.queryByText("Starting your interview…")).not.toBeInTheDocument();
    });

    it("asks again about a key OpenAI couldn't check", async () => {
      const api = fakeInterviewApi({ checkKey: vi.fn(async () => "unknown" as const) });
      const goTo = await show(api);
      await pressStart();
      await waitFor(() => expect(keyField()).toHaveAccessibleDescription(/couldn't check this key/));
      goTo("practise=q2");
      await waitFor(() => expect(api.checkKey).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(keyField()).toHaveAccessibleDescription(/couldn't check this key/));
      expect(api.createSession).not.toHaveBeenCalled();
    });
  });

  it("starts nothing if the student's sign-in ends while the question is looked up", async () => {
    search = new URLSearchParams("practise=q2");
    const lookUp = fakeInterviewApi().question;
    const api = fakeInterviewApi({
      question: vi.fn(async (id) => {
        keepOpenAIKeyFor("ben-1");
        return lookUp(id);
      }),
    });
    render(
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>,
    );
    await waitFor(() => expect(api.question).toHaveBeenCalled());
    expect(await screen.findByLabelText("Your OpenAI key")).toHaveValue("");
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("saves a replaced key without starting an interview, once OpenAI accepts it", async () => {
    const api = fakeInterviewApi({ checkKey: vi.fn(async (key) => (key === "sk-bad" ? "rejected" : "valid")) });
    await renderSetup(api);
    expect(screen.queryByRole("button", { name: "Save key" })).not.toBeInTheDocument(); // it is saved already
    await userEvent.clear(keyField());
    await userEvent.type(keyField(), "sk-bad");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
    expect(readOpenAIKey()).toBe("sk-saved");

    await userEvent.clear(keyField());
    await userEvent.type(keyField(), "sk-new{Enter}");
    expect(await screen.findByText("Key saved for this tab")).toBeInTheDocument();
    expect(readOpenAIKey()).toBe("sk-new");
    expect(screen.queryByRole("button", { name: "Save key" })).not.toBeInTheDocument();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("a key with a character no key has is refused without being sent", async () => {
    const api = await renderSetup();
    await userEvent.clear(keyField());
    await userEvent.type(keyField(), "sk-\u201cpasted\u201d");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
    expect(api.checkKey).not.toHaveBeenCalled();
  });

  it("a key typed but not saved is gone when the page is left", async () => {
    clearOpenAIKey();
    const api = fakeInterviewApi();
    const view = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewSetup api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(view("visible"));
    await userEvent.type(keyField(), "sk-ada");
    rerender(view("hidden"));
    rerender(view("visible"));
    expect(keyField()).toHaveValue("");
  });

  it("a sign-out in another tab empties the field, and a check under way starts and keeps nothing", async () => {
    clearOpenAIKey();
    let fail!: (error: Error) => void;
    const checkKey = vi.fn<() => Promise<KeyStatus>>(async () => "valid");
    checkKey.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const api = await renderSetup(fakeInterviewApi({ checkKey }));
    await userEvent.type(keyField(), "sk-ada");
    await pressStart();
    act(() => {
      keepOpenAIKeyFor(null);
      keepOpenAIKeyFor("ben-1");
    });
    expect(keyField()).toHaveValue("");
    // The next student doesn't wait for the old check.
    await userEvent.type(keyField(), "sk-ben");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByText("Key saved for this tab")).toBeInTheDocument();
    await act(async () => fail(new ApiError(401, "Your sign-in changed.")));
    expect(keyField()).toHaveValue("sk-ben");
    expect(readOpenAIKey()).toBe("sk-ben");
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("a saved key can be removed after its field is emptied", async () => {
    await renderSetup();
    await userEvent.clear(keyField());
    expect(readOpenAIKey()).toBe("sk-saved");
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    expect(readOpenAIKey()).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove key" })).not.toBeInTheDocument();
  });

  it("saving a key goes back to the interview that needed it", async () => {
    search = new URLSearchParams("return=s1&voice=cedar&points=s-old");
    clearOpenAIKey();
    const api = await renderSetup();
    await userEvent.type(keyField(), "sk-new");
    await userEvent.click(screen.getByRole("button", { name: "Save key and go back" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s1?voice=cedar&points=s-old"));
    expect(readOpenAIKey()).toBe("sk-new");
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("removes the key", async () => {
    const api = await renderSetup();
    await userEvent.click(screen.getByRole("button", { name: "Remove key" }));
    expect(keyField()).toHaveValue("");
    expect(readOpenAIKey()).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove key" })).not.toBeInTheDocument();
    await pressStart();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("a practise question waits for a key, then starts", async () => {
    clearOpenAIKey();
    search = new URLSearchParams("practise=q2");
    const api = fakeInterviewApi();
    render(
      <ToastProvider>
        <InterviewSetup api={api} />
      </ToastProvider>,
    );
    expect(await screen.findByText("One question, the one you picked")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    await userEvent.type(keyField(), "sk-good");
    await userEvent.click(screen.getByRole("button", { name: "Save key" })); // only saves it
    expect(await screen.findByText("Key saved for this tab")).toBeInTheDocument();
    expect(api.checkKey).toHaveBeenCalledTimes(1);
    expect(api.createSession).not.toHaveBeenCalled();
    await pressStart();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin"));
    expect(api.createSession).toHaveBeenCalledTimes(1);
    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-quant", questionIds: ["q2"] });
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

  it("estimates the time", async () => {
    await renderSetup();
    expect(screen.getByText(/About/)).toHaveTextContent("About 8 minutes");
  });

  it.each([null, "q2"])(
    "in a browser that can't record speech, names the ones that can and creates nothing (practise: %s)",
    async (practise) => {
      vi.unstubAllGlobals();
      if (practise) search = new URLSearchParams({ practise });
      const api = fakeInterviewApi();
      render(
        <ToastProvider>
          <InterviewSetup api={api} />
        </ToastProvider>,
      );
      expect(await screen.findByText(/can't record your answers/)).toHaveTextContent("Chrome, Edge, Safari or Firefox");
      await waitFor(() => expect(api.tracks).toHaveBeenCalled());
      await act(async () => {});
      const start = screen.getByRole("button", { name: /Start interview/ });
      expect(start).toBeDisabled();
      await userEvent.click(start);
      expect(api.checkKey).not.toHaveBeenCalled();
      expect(api.createSession).not.toHaveBeenCalled();
    },
  );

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

  it("starts the same practise question again when the student comes back for it", async () => {
    search = new URLSearchParams("practise=q2");
    const api = fakeInterviewApi();
    const view = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <InterviewSetup api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(view("visible"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(1));
    rerender(view("hidden"));
    rerender(view("visible"));
    await waitFor(() => expect(router.replace).toHaveBeenCalledTimes(2));
    expect(api.createSession).toHaveBeenCalledTimes(2);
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
