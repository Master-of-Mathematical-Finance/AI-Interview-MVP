import { expect, it, vi } from "vitest";
import { getSupabaseBrowserClient } from "./client";

vi.mock("./env", () => ({ supabaseEnv: () => ({ url: "https://example.org", key: "test" }) }));
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => options.global,
}));

it("adds a transport deadline only to resend and preserves caller cancellation", async () => {
  const transport = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", transport);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  try {
    const client = getSupabaseBrowserClient() as unknown as { fetch: typeof fetch };
    const controller = new AbortController();
    await client.fetch("https://example.org/auth/v1/resend", { signal: controller.signal });
    expect(timeout).toHaveBeenCalledWith(15000);
    controller.abort();
    expect(transport.mock.calls[0][1].signal.aborted).toBe(true);
    await client.fetch("https://example.org/auth/v1/verify");
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[1][1]).toBeUndefined();
  } finally {
    timeout.mockRestore();
    vi.unstubAllGlobals();
  }
});
