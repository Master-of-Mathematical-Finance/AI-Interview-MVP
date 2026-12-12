import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let claims: Record<string, unknown> | null = null;

vi.mock("next/server", () => ({
  connection: vi.fn(async () => {
    calls.push("connection");
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: vi.fn(async () => ({
    auth: {
      getClaims: vi.fn(async () => {
        calls.push("getClaims");
        return { data: claims ? { claims } : null };
      }),
    },
  })),
}));

import { currentAccount } from "./current-account";

describe("currentAccount", () => {
  beforeEach(() => {
    calls.length = 0;
    claims = null;
  });

  it("waits for the request before reading the session's claims", async () => {
    await currentAccount();
    expect(calls).toEqual(["connection", "getClaims"]);
  });

  it("returns the student's name and email from the claims", async () => {
    claims = { email: "ada@mail.utoronto.ca", user_metadata: { display_name: "Ada" } };
    await expect(currentAccount()).resolves.toEqual({ name: "Ada", email: "ada@mail.utoronto.ca" });
  });

  it("returns null when signed out", async () => {
    await expect(currentAccount()).resolves.toBeNull();
  });
});
