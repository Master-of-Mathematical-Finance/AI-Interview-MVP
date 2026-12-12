import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ token: "jwt-abc" as string | null }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseBrowserClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: auth.token ? { access_token: auth.token } : null }, error: null }),
    },
  }),
}));

import { interviewApi } from "./api";

describe("interviewApi.voiceAgent", () => {
  const fetchMock = vi.fn();
  const session = { type: "realtime", model: "gpt-realtime-2.1", instructions: "Be kind." };

  beforeEach(() => {
    auth.token = "jwt-abc";
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ session }), { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  it("gets the session config, and points the call at our API with the student's own token", async () => {
    const setup = await interviewApi.voiceAgent("s 1", "cedar");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://api.test/api/v1/sessions/s%201/voice-agent");
    expect(JSON.parse(init.body)).toEqual({ voice: "cedar" });
    expect(setup.session).toEqual(session);
    expect(setup.callUrl).toBe("http://api.test/api/v1/sessions/s%201/voice-call?voice=cedar");
    expect(Object.keys(setup).sort()).toEqual(["callUrl", "session", "token"]); // no OpenAI credential

    auth.token = "jwt-refreshed";
    await expect(setup.token()).resolves.toBe("jwt-refreshed"); // read when the call starts
  });

  it("the token refuses when the student has signed out", async () => {
    const setup = await interviewApi.voiceAgent("s1", "marin");
    auth.token = null;
    await expect(setup.token()).rejects.toMatchObject({ status: 401 });
  });
});
