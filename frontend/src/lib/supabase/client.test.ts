import { expect, it, vi } from "vitest";

import { readOpenAIKey, saveOpenAIKey } from "@/lib/openai-key";
import { fakeToken } from "@/test/fake-token";

import { getSupabaseBrowserClient } from "./client";

type AuthListener = (event: string, session: { access_token: string } | null) => void;
const auth = vi.hoisted(() => ({ tell: undefined as unknown, getSession: vi.fn() }));

vi.mock("./env", () => ({ supabaseEnv: () => ({ url: "https://example.org", key: "test" }) }));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => ({
    ...options.global,
    auth: { onAuthStateChange: (listener: AuthListener) => (auth.tell = listener), getSession: auth.getSession },
  }),
}));

it("adds a transport deadline to form requests and preserves caller cancellation", async () => {
  const transport = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", transport);

  try {
    const client = getSupabaseBrowserClient() as unknown as { fetch: typeof fetch };
    const controller = new AbortController();
    await client.fetch("https://example.org/auth/v1/resend", { signal: controller.signal });

    controller.abort();
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
    await client.fetch("https://example.org/auth/v1/user");

    expect(transport.mock.calls[1][1]).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("removes the OpenAI key on a sign-out, in any tab, and on any new sign-in, the same student's too", () => {
  getSupabaseBrowserClient();
  const tell = auth.tell as AuthListener;
  const as = (signIn: string, issued = 1) => ({ access_token: fakeToken(signIn, issued) });
  tell("INITIAL_SESSION", as("ada-1"));
  saveOpenAIKey("sk-ada");
  tell("TOKEN_REFRESHED", as("ada-1", 2));
  expect(readOpenAIKey()).toBe("sk-ada");
  tell("SIGNED_OUT", null);
  expect(readOpenAIKey()).toBeNull();

  tell("SIGNED_IN", as("ada-2"));
  saveOpenAIKey("sk-ada");
  tell("SIGNED_IN", as("ben-1")); // ada's session ended without a sign-out
  expect(readOpenAIKey()).toBeNull();

  saveOpenAIKey("sk-ben");
  // This tab was elsewhere while ben signed out and in again: it only finds the new session.
  tell("INITIAL_SESSION", as("ben-2"));
  expect(readOpenAIKey()).toBeNull();
});

it.each([
  ["removes the key when there is no session: this tab missed the sign-out", null, null],
  ["keeps the key when the session couldn't be refreshed: offline, not signed out", new Error("offline"), "sk-ada"],
])("starting without a session, %s", async (_what, error, kept) => {
  getSupabaseBrowserClient();
  const tell = auth.tell as AuthListener;
  tell("SIGNED_IN", { access_token: fakeToken("ada-1") });
  saveOpenAIKey("sk-ada");
  auth.getSession.mockReset().mockResolvedValue({ data: { session: null }, error });
  tell("INITIAL_SESSION", null);
  await vi.waitFor(() => expect(auth.getSession).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve));
  expect(readOpenAIKey()).toBe(kept);
});
