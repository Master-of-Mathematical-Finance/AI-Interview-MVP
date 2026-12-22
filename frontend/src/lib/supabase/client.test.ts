import { expect, it, vi } from "vitest";

import { readOpenAIKey, saveOpenAIKey } from "@/lib/openai-key";
import { fakeToken } from "@/test/fake-token";

import { getSupabaseBrowserClient } from "./client";

type AuthListener = (event: string, session: { access_token: string } | null) => void;
const auth = vi.hoisted(() => ({ tell: undefined as unknown }));

vi.mock("./env", () => ({ supabaseEnv: () => ({ url: "https://example.org", key: "test" }) }));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => ({
    ...options.global,
    auth: { onAuthStateChange: (listener: AuthListener) => (auth.tell = listener) },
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
  tell("INITIAL_SESSION", null); // offline, say: not a sign-out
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
