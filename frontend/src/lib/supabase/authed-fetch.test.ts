import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authedApiFetch } from "./authed-fetch";

function fakeClient(accessToken: string | null) {
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: accessToken ? { access_token: accessToken } : null },
        error: null,
      }),
    },
  };
}

describe("authedApiFetch", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
    fetchMock.mockImplementation(async () => new Response("[]", { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  it("sends the Supabase access token as a bearer token", async () => {
    await authedApiFetch("/api/v1/tracks", {}, fakeClient("jwt-abc"));

    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer jwt-abc");
  });

  it("refuses to call the API without a session", async () => {
    await expect(authedApiFetch("/api/v1/tracks", {}, fakeClient(null))).rejects.toMatchObject({
      status: 401,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
