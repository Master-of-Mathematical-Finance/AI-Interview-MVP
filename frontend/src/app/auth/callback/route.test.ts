import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const SUPABASE_URL = "http://127.0.0.1:54321";
const KEY = "sb_publishable_test";
const SESSION = {
  access_token: "header.payload.signature",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 4_102_444_800,
  refresh_token: "refresh-token",
  user: { id: "11111111-1111-1111-1111-111111111111", aud: "authenticated", email: "a@gmail.com" },
};

/** The PKCE verifier cookies a browser holds after asking for a reset link. */
async function verifierCookies(): Promise<string> {
  const written: { name: string; value: string }[] = [];
  const client = createServerClient(SUPABASE_URL, KEY, {
    cookies: { getAll: () => [], setAll: (cookies) => void written.push(...cookies) },
  });
  await client.auth.resetPasswordForEmail("a@gmail.com", { redirectTo: "http://localhost:3000/auth/callback" });
  expect(written.length).toBeGreaterThan(0);
  return written.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join("; ");
}

describe("GET /auth/callback", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", KEY);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes("/token?grant_type=pkce") ? SESSION : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("writes the session cookie on the redirect to next", async () => {
    const cookie = await verifierCookies();
    const request = new NextRequest("http://localhost:3000/auth/callback?code=abc&next=%2Freset-password", {
      headers: { cookie },
    });

    const response = await GET(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/reset-password");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/token?grant_type=pkce"), expect.anything());
    const session = response.cookies.getAll().find((c) => /^sb-.+-auth-token(\.0)?$/.test(c.name));
    expect(session?.value).toBeTruthy();
    expect(response.headers.get("set-cookie")).toMatch(/sb-[^=]+-auth-token(\.0)?=/);
    // A CDN must not cache a response that carries a session.
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("sends a link without its PKCE verifier back to sign-in, asking Supabase nothing", async () => {
    const request = new NextRequest("http://localhost:3000/auth/callback?code=abc&next=%2Freset-password");

    const response = await GET(request);

    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?error=link&next=%2Freset-password");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.cookies.getAll().some((c) => /auth-token(\.0)?$/.test(c.name) && c.value)).toBe(false);
  });
});
