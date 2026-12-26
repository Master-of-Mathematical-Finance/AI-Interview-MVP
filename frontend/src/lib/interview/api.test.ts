import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: null as string | null, next: [] as string[] }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseBrowserClient: () => ({
    auth: {
      getSession: async () => {
        const token = auth.token;
        auth.token = auth.next.shift() ?? token;
        return { data: { session: token ? { access_token: token } : null }, error: null };
      },
    },
  }),
}));

import { clearOpenAIKey, keepOpenAIKeyFor, readOpenAIKey, saveOpenAIKey } from "@/lib/openai-key";
import { fakeToken } from "@/test/fake-token";

import { interviewApi } from "./api";

describe("interviewApi and the student's OpenAI key", () => {
  const fetchMock = vi.fn();
  const session = { type: "realtime", model: "gpt-realtime-2.1", instructions: "Be kind." };

  beforeEach(() => {
    auth.token = fakeToken("ada-1");
    keepOpenAIKeyFor("ada-1");
    saveOpenAIKey("sk-student");
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ session }), { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  it.each(["standard", "mini"] as const)(
    "gets the %s session config, and points the call at our API with the student's own token",
    async (interviewer) => {
      const setup = await interviewApi.voiceAgent("s 1", "cedar", interviewer);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("http://api.test/api/v1/sessions/s%201/voice-agent");
      expect(JSON.parse(init.body)).toEqual({ voice: "cedar", interviewer });
      expect(setup.session).toEqual(session);
      expect(setup.callUrl).toBe(
        `http://api.test/api/v1/sessions/s%201/voice-call?voice=cedar&interviewer=${interviewer}`,
      );
      expect(init.headers.get("X-OpenAI-Key")).toBe("sk-student");
      expect(setup.headers()).toEqual({ "X-OpenAI-Key": "sk-student" });
      expect(url + setup.callUrl + init.body).not.toContain("sk-student");

      auth.token = fakeToken("ada-1", 2); // refreshed
      await expect(setup.token()).resolves.toBe(auth.token); // read when the call starts
      expect(setup.headers()).toEqual({ "X-OpenAI-Key": "sk-student" });
    },
  );

  const sentKeys = () =>
    fetchMock.mock.calls.map(([url, init]) => [new URL(url).pathname, new Headers(init?.headers).get("X-OpenAI-Key")]);

  it("sends the key with speech and scoring, and with nothing that doesn't call OpenAI", async () => {
    await interviewApi.speech("s1", "q1", "marin", "none");
    await interviewApi.complete("s1");
    await interviewApi.session("s1");
    await interviewApi.saveTurns("s1", []);
    expect(sentKeys()).toEqual([
      ["/api/v1/sessions/s1/speech", "sk-student"],
      ["/api/v1/sessions/s1/complete", "sk-student"],
      ["/api/v1/sessions/s1", null],
      ["/api/v1/sessions/s1/turns", null],
    ]);
  });

  it("asks for a question's hint with the key", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ hint: "Draw a tree." }), { status: 200 }));
    await expect(interviewApi.hint("s1", "q 1")).resolves.toBe("Draw a tree.");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(sentKeys()).toEqual([["/api/v1/sessions/s1/questions/q%201/hint", "sk-student"]]);
  });

  it("gives up on a stalled hint after 65 seconds, so that it can be retried", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))),
    );
    const settled = vi.fn();
    const hint = interviewApi.hint("s1", "q1").catch(settled);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(timeout).toHaveBeenCalledWith(65_000);
    expect(settled).not.toHaveBeenCalled();
    deadline.abort(new DOMException("Timed out", "TimeoutError"));
    await hint;
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }));
    timeout.mockRestore();
  });

  it("checks a key before it is kept", async () => {
    clearOpenAIKey();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ status: "rejected" }), { status: 200 }));
    await expect(interviewApi.checkKey("sk-typed")).resolves.toBe("rejected");
    expect(sentKeys()).toEqual([["/api/v1/openai-key/check", "sk-typed"]]);
    expect(readOpenAIKey()).toBeNull();
    await interviewApi.complete("s1");
    expect(sentKeys()[1]).toEqual(["/api/v1/sessions/s1/complete", null]); // no key, no header
  });

  it("never sends a key kept during an earlier sign-in, the same student's too", async () => {
    auth.token = fakeToken("ada-2"); // signed out and in again in another tab
    await interviewApi.complete("s1");
    expect(sentKeys()).toEqual([["/api/v1/sessions/s1/complete", null]]);
    expect(readOpenAIKey()).toBeNull();
  });

  it("doesn't check a key read during an earlier sign-in", async () => {
    auth.token = fakeToken("ada-2");
    await expect(interviewApi.checkKey("sk-student")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks a key with the very sign-in it was compared with", async () => {
    const mine = fakeToken("ada-1");
    auth.next = [fakeToken("ben-1")]; // signed in right after the token is read
    await expect(interviewApi.checkKey("sk-student")).rejects.toMatchObject({ status: 401 });
    const sent = fetchMock.mock.calls.map(([, init]) => new Headers(init.headers).get("Authorization"));
    expect(sent).toEqual([`Bearer ${mine}`]);
  });

  it.each([
    ["the student signs out", () => null],
    ["another one signs in", () => fakeToken("ben-1")],
  ])("a check doesn't count once %s before OpenAI answers", async (_when, next) => {
    fetchMock.mockImplementation(async () => {
      auth.token = next();
      return new Response(JSON.stringify({ status: "valid" }), { status: 200 });
    });
    await expect(interviewApi.checkKey("sk-student")).rejects.toMatchObject({ status: 401 });
  });

  it("asks our server about the key it keeps, and sends a key only to save or check that one", async () => {
    const saved = { last_four: "1234", saved_at: "2026-12-22T10:00:00Z", usable: true };
    const answers = [{ can_save: true, saved }, { status: "valid" }, saved];
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(answers.shift()), { status: 200 }));
    await expect(interviewApi.keyStorage()).resolves.toEqual({ can_save: true, saved });
    await expect(interviewApi.checkKey()).resolves.toBe("valid");
    await expect(interviewApi.saveKey("sk-new-1234")).resolves.toEqual(saved);
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    await interviewApi.deleteKey();
    expect(sentKeys()).toEqual([
      ["/api/v1/openai-key", null],
      ["/api/v1/openai-key/check", null],
      ["/api/v1/openai-key", "sk-new-1234"],
      ["/api/v1/openai-key", null],
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "PUT", "DELETE"]);
  });

  it("the token refuses when the student has signed out", async () => {
    const setup = await interviewApi.voiceAgent("s1", "marin", "standard");
    auth.token = null;
    await expect(setup.token()).rejects.toMatchObject({ status: 401 });
  });
});
