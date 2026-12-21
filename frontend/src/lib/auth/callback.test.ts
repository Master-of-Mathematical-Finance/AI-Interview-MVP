import { describe, expect, it, vi } from "vitest";

import { handleAuthCallback } from "./callback";

function exchanger(error: unknown = null) {
  return { exchangeCodeForSession: vi.fn().mockResolvedValue({ error }) };
}

const location = (response: Response) => response.headers.get("location");

describe("handleAuthCallback", () => {
  it("swaps the code for a session and continues to a same-site next page", async () => {
    const auth = exchanger();
    const response = await handleAuthCallback(
      new URL("http://localhost:3000/auth/callback?code=abc&next=%2Freset-password"),
      async () => auth,
    );

    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(response.status).toBe(307);
    expect(location(response)).toBe("http://localhost:3000/reset-password");
  });

  it("never redirects to another site", async () => {
    const response = await handleAuthCallback(
      new URL("http://localhost:3000/auth/callback?code=abc&next=https%3A%2F%2Fevil.example"),
      async () => exchanger(),
    );

    expect(location(response)).toBe("http://localhost:3000/");
  });

  it("never redirects off-site through a tab or newline in next", async () => {
    for (const next of ["%2F%09%2Fevil.com", "%2F%0a%2Fevil.com", "%2F%0d%2Fevil.com"]) {
      const response = await handleAuthCallback(
        new URL(`http://localhost:3000/auth/callback?code=abc&next=${next}`),
        async () => exchanger(),
      );

      expect(location(response)).toBe("http://localhost:3000/");
    }
  });

  it("sends an expired or reused link back to sign-in with an error, keeping next", async () => {
    const response = await handleAuthCallback(
      new URL("http://localhost:3000/auth/callback?code=old&next=%2Fquestions"),
      async () => exchanger({ message: "invalid flow state" }),
    );

    expect(location(response)).toBe("http://localhost:3000/sign-in?error=link&next=%2Fquestions");
  });

  it("treats a missing code or a thrown error as a bad link", async () => {
    const getAuth = vi.fn();
    expect(location(await handleAuthCallback(new URL("http://localhost:3000/auth/callback"), getAuth))).toBe(
      "http://localhost:3000/sign-in?error=link",
    );
    expect(getAuth).not.toHaveBeenCalled();

    const throwing = { exchangeCodeForSession: vi.fn().mockRejectedValue(new Error("network")) };
    expect(
      location(await handleAuthCallback(new URL("http://localhost:3000/auth/callback?code=x"), async () => throwing)),
    ).toBe("http://localhost:3000/sign-in?error=link");
  });
});
