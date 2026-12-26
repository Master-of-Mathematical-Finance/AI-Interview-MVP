import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { statSync } from "node:fs";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import {
  clearOpenAIKey,
  keepOpenAIKeyFor,
  readOpenAIKey,
  saveOpenAIKey,
  setKeyStorage,
  type KeyStorage,
  type SavedKey,
} from "@/lib/openai-key";
import type { InterviewApi, KeyStatus } from "@/lib/interview/api";
import { VOICES } from "@/lib/interview/voices";
import { config } from "@/proxy";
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
const counts = () => screen.getByRole("group", { name: "Number of questions" });

describe("InterviewSetup", () => {
  beforeEach(() => {
    search = new URLSearchParams();
    Object.values(router).forEach((fn) => fn.mockReset());
    localStorage.clear();
    keepOpenAIKeyFor("ada-1");
    saveOpenAIKey("sk-saved");
    vi.stubGlobal("SpeechRecognition", class {}); // jsdom has none
  });
  afterEach(() => vi.unstubAllGlobals());

  const keyField = () => screen.getByLabelText("Your OpenAI key");
  const pressStart = () => userEvent.click(screen.getByRole("button", { name: /Start interview/ }));

  it("shows the photo beside the form, after it in the page, from our own site and with no text over it", async () => {
    await renderSetup();
    const photo = screen.getByRole("img", { name: "An empty meeting room with a long table" });
    expect(photo).toHaveAttribute("src", "/photos/meeting-room.jpg");
    expect(document.querySelector(".iv-setup")!.lastElementChild).toBe(photo);
    expect(document.querySelector("figcaption")).toBeNull();
    const start = screen.getByRole("button", { name: "Start interview" });
    expect(start.compareDocumentPosition(photo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "Number of questions" })).toHaveLength(1);
  });

  it("asks for a key when there is none, and starts nothing", async () => {
    clearOpenAIKey();
    const api = await renderSetup();
    expect(keyField()).toHaveValue("");
    expect(keyField()).toHaveAttribute("type", "password"); // masked
    expect(screen.getByText(/OpenAI bills you/)).toHaveTextContent("It runs the interviewer and the scoring");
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
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"));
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
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
    );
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
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
    );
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
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
    );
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
        await waitFor(() =>
          expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
        );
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
    await waitFor(() => expect(keyField()).toBeEnabled());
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
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/interview/s1?voice=cedar&interviewer=standard&points=s-old"),
    );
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

  describe("where our server keeps keys", () => {
    const SAVED = { last_four: "9xYz", saved_at: "2026-12-01T10:00:00Z", usable: true };

    /** A server that keeps one key, as ours does. */
    function keepingApi(first: SavedKey | null = SAVED, overrides: Partial<InterviewApi> = {}) {
      let saved = first;
      return fakeInterviewApi({
        keyStorage: vi.fn(async () => ({ can_save: true, saved })),
        saveKey: vi.fn(async (key: string) => {
          saved = { last_four: key.slice(-4), saved_at: "2026-12-22T10:00:00Z", usable: true };
          return saved;
        }),
        deleteKey: vi.fn(async () => {
          saved = null;
        }),
        ...overrides,
      });
    }
    const button = (name: string) => screen.getByRole("button", { name });

    beforeEach(() => clearOpenAIKey());
    afterEach(() => setKeyStorage(null));

    it("says which key is saved, never shows it, and starts with it", async () => {
      const api = await renderSetup(keepingApi());
      const field = await screen.findByRole("region", { name: "Your OpenAI key" });
      expect(field).toHaveTextContent("Saved, ending in 9xYz");
      expect(field.querySelector("input")).toBeNull();
      await pressStart();
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
      );
      expect(api.checkKey).toHaveBeenCalledWith(); // the server's own copy
      expect(api.saveKey).not.toHaveBeenCalled();
    });

    it("says where the key is kept and how to delete it", async () => {
      await renderSetup(keepingApi(null));
      const kept = /encrypted in our database, only for your account, until you delete it here/;
      expect(keyField()).toHaveAccessibleDescription(kept);
      await userEvent.type(keyField(), "sk-new-1234{Enter}");
      expect(await screen.findByText(/ending in/)).toHaveTextContent("1234");
      expect(screen.getByText(kept)).toBeInTheDocument();
    });

    it("focus follows between the saved key and the field", async () => {
      await renderSetup(keepingApi());
      await userEvent.click(button("Replace key"));
      expect(keyField()).toHaveFocus();
      await userEvent.click(button("Keep the saved key"));
      expect(button("Replace key")).toHaveFocus();
      await userEvent.click(button("Delete key"));
      await waitFor(() => expect(keyField()).toHaveFocus());
      await userEvent.type(keyField(), "sk-new-1234{Enter}");
      await waitFor(() => expect(button("Replace key")).toHaveFocus());
    });

    it("asks for a key when the saved one was deleted elsewhere", async () => {
      const gone = vi.fn(async () => Promise.reject(new ApiError(503, "No OpenAI API key")));
      const api = keepingApi(SAVED, { checkKey: gone });
      await renderSetup(api);
      vi.mocked(api.keyStorage).mockResolvedValue({ can_save: true, saved: null });
      await pressStart();
      expect(await screen.findByRole("alert")).toHaveTextContent("Enter your OpenAI key to start");
      expect(keyField()).toHaveValue("");
      await waitFor(() => expect(keyField()).toHaveFocus());
      expect(api.createSession).not.toHaveBeenCalled();
    });

    it("keeps the saved key when our server is only busy, and starts once it isn't", async () => {
      const api = await renderSetup(keepingApi());
      vi.mocked(api.checkKey).mockRejectedValueOnce(new ApiError(503, "Busy"));
      await pressStart();
      expect(await screen.findByText(/Couldn't start the interview/)).toBeInTheDocument();
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
      expect(api.createSession).not.toHaveBeenCalled();
      await pressStart();
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
      );
    });

    it("a key typed stays on screen when another turns out to be saved, and only what is on screen is used", async () => {
      setKeyStorage({ can_save: true, saved: null });
      let answer!: (now: KeyStorage) => void;
      const api = keepingApi(null, { keyStorage: () => new Promise((resolve) => (answer = resolve)) });
      await renderSetup(api);
      await userEvent.type(keyField(), "sk-typed-5678");
      await act(async () => answer({ can_save: true, saved: SAVED }));
      expect(keyField()).toHaveValue("sk-typed-5678");
      await userEvent.click(button("Keep the saved key"));
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalled());
      expect(api.checkKey).toHaveBeenCalledWith();
      expect(api.saveKey).not.toHaveBeenCalled();
    });

    it("a copy left in the tab is never used in place of the saved key, though the page was left meanwhile", async () => {
      saveOpenAIKey("sk-old-0000");
      let answer!: (now: KeyStorage) => void;
      const api = keepingApi(SAVED, { keyStorage: vi.fn(() => new Promise<KeyStorage>((go) => (answer = go))) });
      const page = (
        <ToastProvider>
          <InterviewSetup api={api} />
        </ToastProvider>
      );
      const { unmount } = render(page);
      unmount();
      await act(async () => answer({ can_save: true, saved: SAVED }));
      expect(readOpenAIKey()).toBeNull();
      render(page); // its own question isn't answered yet
      expect(await screen.findByText(/ending in/)).toHaveTextContent("9xYz");
      await screen.findByText(/About/);
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalled());
      expect(api.checkKey).toHaveBeenCalledWith();
      expect(api.saveKey).not.toHaveBeenCalled();
    });

    it("a copy left in the tab doesn't replace what is being typed", async () => {
      saveOpenAIKey("sk-old-0000");
      setKeyStorage({ can_save: false, saved: null }); // it couldn't be asked before
      let answer!: (now: KeyStorage) => void;
      const api = keepingApi(null, { keyStorage: () => new Promise((resolve) => (answer = resolve)) });
      await renderSetup(api);
      await userEvent.clear(keyField());
      await userEvent.type(keyField(), "sk-typed-5678");
      await act(async () => answer({ can_save: true, saved: null }));
      expect(keyField()).toHaveValue("sk-typed-5678");
      expect(readOpenAIKey()).toBeNull();
      await pressStart();
      await waitFor(() => expect(api.saveKey).toHaveBeenCalledWith("sk-typed-5678"));
    });

    it("a practise question doesn't start by itself with a key that is only typed", async () => {
      search = new URLSearchParams("practise=q2");
      setKeyStorage({ can_save: true, saved: null });
      let answer!: (now: KeyStorage) => void;
      const api = keepingApi(null, { keyStorage: () => new Promise((resolve) => (answer = resolve)) });
      render(
        <ToastProvider>
          <InterviewSetup api={api} />
        </ToastProvider>,
      );
      await userEvent.type(keyField(), "sk-typed-5678");
      await act(async () => answer({ can_save: true, saved: SAVED }));
      expect(keyField()).toHaveValue("sk-typed-5678");
      expect(api.checkKey).not.toHaveBeenCalled();
      expect(api.saveKey).not.toHaveBeenCalled();
      expect(api.createSession).not.toHaveBeenCalled();
    });

    it.each([
      ["one is saved: that one is used", SAVED],
      ["none is saved: it goes to the field", null],
    ])("the tab's key, checked while our server says that %s", async (_, found) => {
      search = new URLSearchParams("practise=q2");
      saveOpenAIKey("sk-tab-0000");
      setKeyStorage({ can_save: false, saved: null }); // it couldn't be asked before
      let answer!: (now: KeyStorage) => void;
      let check!: (status: "valid") => void;
      const api = keepingApi(found, {
        keyStorage: () => new Promise((resolve) => (answer = resolve)),
        checkKey: vi.fn(() => new Promise<"valid">((resolve) => (check = resolve))),
      });
      render(
        <ToastProvider>
          <InterviewSetup api={api} />
        </ToastProvider>,
      );
      await waitFor(() => expect(api.checkKey).toHaveBeenCalledWith("sk-tab-0000"));
      await act(async () => answer({ can_save: true, saved: found }));
      await act(async () => check("valid"));
      expect(api.saveKey).not.toHaveBeenCalled();
      expect(readOpenAIKey()).toBeNull();
      if (found)
        await waitFor(() =>
          expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
        );
      else {
        expect(keyField()).toHaveValue("sk-tab-0000");
        expect(api.createSession).not.toHaveBeenCalled();
      }
    });

    it("doesn't wait for long to hear what is saved: a key can be entered, and Start works again", async () => {
      const never = () => new Promise<never>(() => {});
      const { unmount } = render(
        <ToastProvider>
          <InterviewSetup api={keepingApi(null, { keyStorage: never })} />
        </ToastProvider>,
      );
      expect(keyField()).toBeDisabled();
      await waitFor(() => expect(keyField()).toBeEnabled(), { timeout: 4_500 });
      unmount();

      setKeyStorage({ can_save: true, saved: SAVED });
      const busy = async () => Promise.reject(new ApiError(503, "Busy"));
      await renderSetup(keepingApi(SAVED, { keyStorage: never, checkKey: busy }));
      await pressStart();
      expect(await screen.findByText(/Couldn't start the interview/, {}, { timeout: 4_500 })).toBeInTheDocument();
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
      expect(screen.getByRole("button", { name: /Start interview/ })).toBeEnabled();
    }, 12_000);

    it("still knows the saved key when asking about it again fails", async () => {
      setKeyStorage({ can_save: true, saved: SAVED });
      await renderSetup(keepingApi(SAVED, { keyStorage: vi.fn(async () => Promise.reject(new Error("offline"))) }));
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
    });

    it("an answer from before a deletion doesn't bring the key back", async () => {
      setKeyStorage({ can_save: true, saved: SAVED });
      let answer!: (now: KeyStorage) => void;
      await renderSetup(keepingApi(SAVED, { keyStorage: () => new Promise((resolve) => (answer = resolve)) }));
      await userEvent.click(button("Delete key"));
      await act(async () => answer({ can_save: true, saved: SAVED }));
      expect(screen.queryByText(/ending in/)).not.toBeInTheDocument();
    });

    it("the next student doesn't see it", async () => {
      const mine = vi.fn(async () => ({ can_save: true, saved: SAVED as SavedKey | null }));
      await renderSetup(keepingApi(SAVED, { keyStorage: mine }));
      expect(screen.getByText(/ending in/)).toBeInTheDocument();
      mine.mockImplementation(() => new Promise(() => {})); // not answered yet
      act(() => keepOpenAIKeyFor("ben-1"));
      expect(screen.queryByText(/ending in/)).not.toBeInTheDocument();
    });

    it("a new key is saved by the server, and the browser keeps no copy", async () => {
      const api = await renderSetup(keepingApi(null));
      await userEvent.type(keyField(), "sk-new-1234");
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalled());
      expect(api.saveKey).toHaveBeenCalledWith("sk-new-1234");
      expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain("sk-new-1234");
    });

    it("removes the copy the earlier version kept, and saves it once the student goes on", async () => {
      saveOpenAIKey("sk-tab-5678");
      const api = await renderSetup(keepingApi(null));
      await waitFor(() => expect(readOpenAIKey()).toBeNull());
      expect(keyField()).toHaveValue("sk-tab-5678");
      expect(api.saveKey).not.toHaveBeenCalled(); // not without the student
      await userEvent.click(button("Save key"));
      expect(await screen.findByText(/ending in/)).toHaveTextContent("5678");
      expect(readOpenAIKey()).toBeNull();
    });

    it("removes that copy when a key is saved already, and uses the saved one", async () => {
      saveOpenAIKey("sk-tab-5678");
      await renderSetup(keepingApi());
      expect(await screen.findByText(/ending in/)).toHaveTextContent("9xYz");
      expect(readOpenAIKey()).toBeNull();
    });

    it("the saved key can be replaced", async () => {
      const api = await renderSetup(keepingApi());
      await userEvent.click(button("Replace key"));
      expect(keyField()).toHaveValue("");
      await userEvent.click(button("Keep the saved key"));
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
      await userEvent.click(button("Replace key"));
      await userEvent.type(keyField(), "sk-new-1234{Enter}");
      expect(await screen.findByText(/ending in/)).toHaveTextContent("1234");
      expect(api.createSession).not.toHaveBeenCalled();
    });

    it("a rejected replacement leaves the saved key", async () => {
      const api = await renderSetup(keepingApi(SAVED, { checkKey: vi.fn(async () => "rejected" as const) }));
      await userEvent.click(button("Replace key"));
      await userEvent.type(keyField(), "sk-bad{Enter}");
      expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
      expect(api.saveKey).not.toHaveBeenCalled();
      await userEvent.click(button("Keep the saved key"));
      expect(screen.getByText(/ending in/)).toHaveTextContent("9xYz");
    });

    it("the saved key can be deleted", async () => {
      const api = await renderSetup(keepingApi());
      await userEvent.click(button("Delete key"));
      expect(await screen.findByText("Key deleted")).toBeInTheDocument();
      expect(api.deleteKey).toHaveBeenCalled();
      expect(keyField()).toHaveValue("");
      await pressStart();
      expect(screen.getByRole("alert")).toHaveTextContent("Enter your OpenAI key to start");
    });

    it("says when the key couldn't be deleted, and still shows it", async () => {
      await renderSetup(keepingApi(SAVED, { deleteKey: vi.fn(async () => Promise.reject(new Error("offline"))) }));
      await userEvent.click(button("Delete key"));
      expect(await screen.findByText(/Couldn't delete the key/)).toBeInTheDocument();
      expect(screen.getByText(/ending in/)).toBeInTheDocument();
    });

    it("a saved key OpenAI rejects leads to entering a new one", async () => {
      const api = await renderSetup(keepingApi(SAVED, { checkKey: vi.fn(async () => "rejected" as const) }));
      await pressStart();
      expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
      expect(keyField()).toHaveValue("");
      expect(api.createSession).not.toHaveBeenCalled();
    });

    it("so does a new key the server refuses to save", async () => {
      const refused = vi.fn(async () => Promise.reject(new ApiError(424, "OpenAI didn't accept this API key")));
      const api = await renderSetup(keepingApi(null, { saveKey: refused }));
      await userEvent.type(keyField(), "sk-new-1234");
      await pressStart();
      expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept this key");
      expect(api.createSession).not.toHaveBeenCalled();
    });

    it("asks again for a saved key the server can't use any more", async () => {
      const api = await renderSetup(keepingApi({ ...SAVED, usable: false }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Your saved key can't be used any more");
      expect(keyField()).toHaveValue("");
      await userEvent.click(button("Delete key"));
      await waitFor(() => expect(api.deleteKey).toHaveBeenCalled());
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("a practise question starts by itself with the saved key", async () => {
      search = new URLSearchParams("practise=q2");
      render(
        <ToastProvider>
          <InterviewSetup api={keepingApi()} />
        </ToastProvider>,
      );
      await waitFor(() =>
        expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
      );
    });

    it("saving a key goes back to the interview that needed it, and so does the saved one", async () => {
      search = new URLSearchParams("return=s7&voice=coral");
      await renderSetup(keepingApi());
      await userEvent.click(button("Go back to your interview"));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s7?voice=coral&interviewer=standard"));
    });

    it("keeps the key for this tab when the server can't say", async () => {
      const api = keepingApi(null, { keyStorage: vi.fn(async () => Promise.reject(new Error("offline"))) });
      await renderSetup(api);
      await waitFor(() => expect(keyField()).toBeEnabled());
      expect(keyField()).toHaveAccessibleDescription(/forgotten when you close this tab/);
      await userEvent.type(keyField(), "sk-new-1234{Enter}");
      expect(await screen.findByText("Key saved for this tab")).toBeInTheDocument();
      expect(readOpenAIKey()).toBe("sk-new-1234");
      expect(api.saveKey).not.toHaveBeenCalled();
    });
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
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
    );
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
    await userEvent.click(within(counts()).getByRole("button", { name: "5" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Interviewer voice" }));
    await userEvent.click(screen.getByRole("option", { name: "Coral" }));

    await userEvent.click(screen.getByRole("button", { name: /Start interview/ }));

    expect(api.createSession).toHaveBeenCalledWith({ trackId: "track-quant", questionCount: 5 });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=coral&interviewer=standard"));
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
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=cedar&interviewer=standard"));
    expect(api.createSession).toHaveBeenCalled();
  });

  describe("choosing the interviewer", () => {
    const interviewers = () => screen.getByRole("group", { name: "Interviewer" });
    const option = (name: string) => within(interviewers()).getByRole("radio", { name });

    it("offers Standard, chosen by default, and Mini, and says how they differ", async () => {
      await renderSetup();
      expect(within(interviewers()).getAllByRole("radio")).toEqual([option("Standard"), option("Mini")]);
      expect(option("Standard")).toBeChecked();
      expect(option("Standard")).toHaveAccessibleDescription(/best quality/);
      expect(option("Mini")).toHaveAccessibleDescription(/Costs less.*may make more mistakes/);
      await pressStart();
      await waitFor(() =>
        expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
      );
    });

    it("starts with Mini, and remembers it", async () => {
      await renderSetup();
      await userEvent.click(screen.getByText("Mini"));
      expect(option("Mini")).toBeChecked();
      expect(option("Standard")).not.toBeChecked();
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=mini"));

      cleanup();
      await renderSetup();
      expect(option("Mini")).toBeChecked();
    });

    it("a practise link uses the remembered one", async () => {
      localStorage.setItem("superday.interviewer", "mini");
      search = new URLSearchParams("practise=q2");
      render(
        <ToastProvider>
          <InterviewSetup api={fakeInterviewApi()} />
        </ToastProvider>,
      );
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=mini"));
    });

    it("can be changed by keyboard", async () => {
      await renderSetup();
      act(() => option("Standard").focus());
      await userEvent.keyboard("{ArrowRight}");
      expect(option("Mini")).toBeChecked();
    });

    it.each([
      ["Start", "", /Start interview/],
      ["Save key and go back", "return=s1&voice=marin&interviewer=standard", "Save key and go back"],
    ])("can't be changed while %s checks the key", async (_, query, button) => {
      search = new URLSearchParams(query);
      clearOpenAIKey();
      let refuse = () => {};
      const checkKey = vi.fn(() => new Promise<never>((_, reject) => (refuse = () => reject(new Error("down")))));
      await renderSetup(fakeInterviewApi({ checkKey }));
      await userEvent.type(keyField(), "sk-new");
      await userEvent.click(screen.getByRole("button", { name: button }));
      expect(checkKey).toHaveBeenCalled();
      await userEvent.click(screen.getByText("Mini"));
      expect(option("Standard")).toBeChecked();
      expect(option("Mini")).toBeDisabled();
      await act(async () => refuse());
      expect(option("Mini")).toBeEnabled();
    });

    it("forgets one chosen for an interview the student went back to without saving a key", async () => {
      search = new URLSearchParams("return=s1&voice=cedar&interviewer=standard");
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
      await screen.findByText(/About/);
      await userEvent.click(option("Mini"));
      rerender(view("hidden"));
      rerender(view("visible"));
      expect(option("Standard")).toBeChecked();
      await userEvent.type(keyField(), "sk-new");
      await userEvent.click(screen.getByRole("button", { name: "Save key and go back" }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s1?voice=cedar&interviewer=standard"));
    });

    it("saving a key goes back to the interview with the one chosen here instead", async () => {
      search = new URLSearchParams("return=s1&voice=cedar&interviewer=mini");
      clearOpenAIKey();
      await renderSetup();
      await userEvent.click(option("Standard"));
      await userEvent.type(keyField(), "sk-new");
      await userEvent.click(screen.getByRole("button", { name: "Save key and go back" }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s1?voice=cedar&interviewer=standard"));
    });

    it("saving a key goes back to the interview with its own interviewer", async () => {
      search = new URLSearchParams("return=s1&voice=cedar&interviewer=mini");
      clearOpenAIKey();
      await renderSetup();
      expect(option("Mini")).toBeChecked(); // though Standard is what this browser remembers
      await userEvent.type(keyField(), "sk-new");
      await userEvent.click(screen.getByRole("button", { name: "Save key and go back" }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s1?voice=cedar&interviewer=mini"));
    });
  });

  describe("hearing the voices", () => {
    let playing: string | null;
    let players: FakeAudio[];
    let broken: string | null;
    class FakeAudio {
      onended: (() => void) | null = null;
      constructor(readonly src: string) {
        players.push(this);
      }
      play = vi.fn(async () => {
        if (broken && this.src.includes(broken)) throw new Error("NotSupportedError");
        playing = this.src;
      });
      pause = vi.fn(() => {
        if (playing === this.src) playing = null;
      });
    }
    beforeEach(() => {
      playing = broken = null;
      players = [];
      vi.stubGlobal("Audio", FakeAudio);
    });
    const button = (name: string) => screen.getByRole("button", { name });
    const open = async () => {
      await renderSetup();
      await userEvent.click(button("Hear the voices"));
    };

    it("ships a recording of every voice", () => {
      for (const voice of VOICES) expect(statSync(`public/voices/${voice}.mp3`).size).toBeGreaterThan(10_000);
      // Like the pictures, they aren't sent through the sign-in check.
      expect(new RegExp(`^${config.matcher[0]}$`).test("/voices/marin.mp3")).toBe(false);
    });

    it("is offered once there is a working key", async () => {
      clearOpenAIKey();
      await renderSetup();
      await userEvent.type(keyField(), "sk-new");
      expect(screen.queryByRole("button", { name: "Hear the voices" })).not.toBeInTheDocument();
      await userEvent.click(button("Save key"));
      expect(await screen.findByRole("button", { name: "Hear the voices" })).toBeInTheDocument();
    });

    it("isn't offered with a key OpenAI rejects", async () => {
      clearOpenAIKey();
      await renderSetup(fakeInterviewApi({ checkKey: vi.fn(async () => "rejected" as const) }));
      await userEvent.type(keyField(), "sk-bad");
      await userEvent.click(button("Save key"));
      expect(await screen.findByRole("alert")).toHaveTextContent("OpenAI didn't accept");
      expect(screen.queryByRole("button", { name: "Hear the voices" })).not.toBeInTheDocument();
    });

    it("plays and stops each voice, one at a time", async () => {
      await open();
      expect(screen.getAllByRole("button", { name: /^Play / })).toHaveLength(VOICES.length);
      await userEvent.click(button("Play Coral"));
      expect(playing).toBe("/voices/coral.mp3");
      await userEvent.click(button("Play Echo"));
      expect(players[0].pause).toHaveBeenCalled();
      expect(playing).toBe("/voices/echo.mp3");
      expect(screen.getAllByRole("button", { name: /^Stop / })).toHaveLength(1);
      await userEvent.click(button("Stop Echo"));
      expect(playing).toBeNull();
      expect(button("Play Echo")).toBeInTheDocument();
    });

    it("a sample that ends can be played again", async () => {
      await open();
      await userEvent.click(button("Play Coral"));
      act(() => players[0].onended!());
      expect(button("Play Coral")).toBeInTheDocument();
    });

    it("starting the interview stops the sample", async () => {
      await open();
      await userEvent.click(button("Play Coral"));
      expect(playing).not.toBeNull();
      await pressStart(); // reached with Tab, the list still open
      expect(playing).toBeNull();
      await waitFor(() => expect(router.push).toHaveBeenCalled());
    });

    it("remembers the choice in this browser", async () => {
      await open();
      await userEvent.click(screen.getByRole("radio", { name: "Sage" }));
      await userEvent.click(button("Use Sage"));
      expect(screen.getByRole("combobox", { name: "Interviewer voice" })).toHaveTextContent("Sage");
      cleanup();
      await renderSetup();
      expect(screen.getByRole("combobox", { name: "Interviewer voice" })).toHaveTextContent("Sage");
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=sage&interviewer=standard"));
    });

    it("a voice can be chosen though the browser won't remember it", async () => {
      vi.stubGlobal("localStorage", undefined); // reading or writing it throws
      await open();
      await userEvent.click(screen.getByRole("radio", { name: "Sage" }));
      await userEvent.click(button("Use Sage"));
      await pressStart();
      await waitFor(() => expect(router.push).toHaveBeenCalledWith("/interview/s-new?voice=sage&interviewer=standard"));
    });

    it("works with the keyboard alone", async () => {
      await renderSetup();
      button("Hear the voices").focus();
      await userEvent.keyboard("{Enter}");
      expect(screen.getByRole("dialog", { name: "Choose a voice" })).toHaveFocus();
      await userEvent.tab(); // Close
      await userEvent.tab();
      expect(screen.getByRole("radio", { name: "Marin (recommended)" })).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      expect(screen.getByRole("radio", { name: "Cedar (recommended)" })).toBeChecked();
      await userEvent.tab();
      expect(button("Play Cedar (recommended)")).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      expect(playing).toBe("/voices/cedar.mp3");
      expect(button("Stop Cedar (recommended)")).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      expect(playing).toBeNull();
      await userEvent.keyboard("{Enter}");
      expect(playing).toBe("/voices/cedar.mp3");
      await userEvent.keyboard("{Escape}");
      expect(playing).toBeNull();
      expect(button("Hear the voices")).toHaveFocus();
    });

    it("says when a sample can't be played", async () => {
      broken = "coral";
      await open();
      await userEvent.click(button("Play Coral"));
      expect(await screen.findByText(/Couldn't play Coral/)).toHaveAttribute("role", "status");
      expect(button("Play Coral")).toBeInTheDocument();
      await userEvent.click(button("Play Echo"));
      expect(screen.queryByText(/Couldn't play/)).not.toBeInTheDocument();
    });
  });

  it("asks how many questions with one control, and uses all a topic has when it has fewer", async () => {
    const api = await renderSetup();
    expect(
      within(counts())
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["3", "5", "8", "10"]);
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(within(counts()).getByRole("button", { pressed: true })).toHaveTextContent("3");

    await userEvent.click(within(counts()).getByRole("button", { name: "10" }));
    await userEvent.click(within(topics()).getByRole("radio", { name: /Brain teasers/ })); // it has 2
    expect(screen.getByText(/About/)).toHaveTextContent(/for 2 questions$/);
    await pressStart();
    expect(api.createSession).toHaveBeenCalledWith(expect.objectContaining({ questionCount: 2 }));
  });

  it.each([3, 5, 8, 10])("asks for %i questions when that many are chosen", async (count) => {
    const api = await renderSetup();
    await userEvent.click(within(counts()).getByRole("button", { name: String(count) }));
    await pressStart();
    expect(api.createSession).toHaveBeenCalledWith(expect.objectContaining({ questionCount: count }));
  });

  it("keeps to the choices: no how-to list, one count control, and the microphone only when something is wrong", async () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: () => {} } });
    await renderSetup();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText(/microphone|Mic and/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Your voice is sent to OpenAI during the call/)).toBeInTheDocument();
  });

  it("says when the browser has no microphone to offer", async () => {
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: undefined });
    await renderSetup();
    expect(screen.getByText("This browser doesn't let this page use a microphone")).toBeInTheDocument();
  });

  it("estimates the time", async () => {
    await renderSetup();
    expect(screen.getByText(/About/)).toHaveTextContent("About 8 minutes for 3 questions");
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

  it("shows no recent interviews: they are on the account page", async () => {
    const past = { session_id: "a", track_name: "Past quant", started_at: "2026-12-01T10:00:00Z", overall_score: 6.2 };
    const progress = vi.fn(async () => ({
      sessions: [{ ...past, topic_scores: {}, question_count: 5, answered_count: 4 }],
      topics: [],
    }));
    await renderSetup(Object.assign(fakeInterviewApi(), { progress }));
    await act(async () => {});
    expect(progress).not.toHaveBeenCalled();
    expect(screen.queryByText("Recent interviews")).not.toBeInTheDocument();
    expect(screen.queryByText(/Past quant/)).not.toBeInTheDocument();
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
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith("/interview/s-new?voice=marin&interviewer=standard"),
    );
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
