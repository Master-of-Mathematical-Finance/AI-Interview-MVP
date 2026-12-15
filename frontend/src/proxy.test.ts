// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const CACHE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
  Expires: "0",
  Pragma: "no-cache",
};

let signedIn = false;

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    { cookies }: { cookies: { setAll: (c: unknown[], h: Record<string, string>) => void } },
  ) => ({
    auth: {
      getClaims: async () => {
        // Refreshing the session writes new cookies, with the cache headers.
        cookies.setAll([{ name: "sb-test-auth-token", value: "refreshed", options: { path: "/" } }], CACHE_HEADERS);
        return { data: signedIn ? { claims: { sub: "user" } } : null };
      },
    },
  }),
}));

import { proxy } from "./proxy";

describe("proxy", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  });

  it("keeps a refreshed-session response out of shared caches", async () => {
    signedIn = true;
    const response = await proxy(new NextRequest("http://localhost:3000/practice"));

    expect(response.headers.get("location")).toBeNull();
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("refreshed");
    expect(response.headers.get("cache-control")).toBe(CACHE_HEADERS["Cache-Control"]);
    expect(response.headers.get("pragma")).toBe("no-cache");
  });

  it("puts the cookies and cache headers on a redirect too", async () => {
    signedIn = false;
    const response = await proxy(new NextRequest("http://localhost:3000/practice"));

    expect(response.headers.get("location")).toContain("/sign-in?next=%2Fpractice");
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("refreshed");
    expect(response.headers.get("cache-control")).toBe(CACHE_HEADERS["Cache-Control"]);
    expect(response.headers.get("expires")).toBe("0");
  });

  it("forwards a stray email-link code on the home page to /auth/callback", async () => {
    signedIn = false;
    const response = await proxy(new NextRequest("http://localhost:3000/?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f"));

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/auth/callback?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f&next=%2F",
    );
    expect(response.cookies.get("sb-test-auth-token")?.value).toBe("refreshed");
  });

  it("sends an expired email link's error to sign-in", async () => {
    signedIn = false;
    const response = await proxy(
      new NextRequest("http://localhost:3000/?error=access_denied&error_code=otp_expired&error_description=x"),
    );

    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in?error=link");
  });

  it("sends a bare otp_expired landing to sign-in and leaves an app error code alone", async () => {
    signedIn = false;
    const expired = await proxy(new NextRequest("http://localhost:3000/?error_code=otp_expired"));
    expect(expired.headers.get("location")).toBe("http://localhost:3000/sign-in?error=link");

    signedIn = true;
    const app = await proxy(new NextRequest("http://localhost:3000/interview?error_code=mic"));
    expect(app.headers.get("location")).toBeNull();
  });

  it("lets /auth/callback handle its own code", async () => {
    signedIn = false;
    const response = await proxy(
      new NextRequest("http://localhost:3000/auth/callback?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f&next=%2F"),
    );

    expect(response.headers.get("location")).toBeNull();
  });

  it("explains missing Supabase settings", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    await expect(proxy(new NextRequest("http://localhost:3000/practice"))).rejects.toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
  });
});
