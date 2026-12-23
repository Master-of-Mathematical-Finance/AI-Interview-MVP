import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiFetch, apiUrl } from "./api";

describe("apiUrl", () => {
  it("joins the base URL and path without doubling slashes", () => {
    expect(apiUrl("/health", "http://localhost:8000/")).toBe("http://localhost:8000/health");
    expect(apiUrl("api/v1/tracks", "http://localhost:8000")).toBe("http://localhost:8000/api/v1/tracks");
  });

  it("throws when no base URL is configured", () => {
    expect(() => apiUrl("/health", "")).toThrow(/NEXT_PUBLIC_API_URL/);
  });
});

describe("apiUrl on a site that serves the API itself", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_API_URL", "/"));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("is the page's own address in the browser, in full (a voice call needs it so)", () => {
    expect(apiUrl("/api/v1/tracks")).toBe(`${window.location.origin}/api/v1/tracks`);
  });

  it("is the backend's own address on the server, and an error while building, when there is none", () => {
    vi.stubGlobal("window", undefined);
    vi.stubEnv("BACKEND_URL", "http://backend.internal/");
    expect(apiUrl("/api/v1/tracks")).toBe("http://backend.internal/api/v1/tracks");
    vi.stubEnv("BACKEND_URL", undefined);
    expect(() => apiUrl("/api/v1/tracks")).toThrow(/^BACKEND_URL/);
  });
});

describe("apiFetch", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    fetchMock.mockReset();
  });

  it("returns parsed JSON and sends JSON headers", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));

    const data = await apiFetch<{ status: string }>("/health");

    expect(data).toEqual({ status: "ok" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://api.test/health");
    expect(new Headers(init.headers).get("Accept")).toBe("application/json");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
  });

  it("sends the access token as a bearer token", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await apiFetch("/api/v1/tracks", { accessToken: "jwt-123" });

    const [, init] = fetchMock.mock.calls[0];
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer jwt-123");
  });

  it("throws ApiError with the status and server detail on failure", async () => {
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 }),
    );

    await expect(apiFetch("/api/v1/tracks")).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Not authenticated",
    });
    await expect(apiFetch("/api/v1/tracks")).rejects.toBeInstanceOf(ApiError);
  });
});
