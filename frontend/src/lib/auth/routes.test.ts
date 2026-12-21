import { describe, expect, it } from "vitest";

import { emailLinkLanding, routeDecision } from "./routes";

describe("routeDecision", () => {
  it("lets anyone see the home and sign-in pages", () => {
    expect(routeDecision("/", false)).toEqual({ type: "next" });
    expect(routeDecision("/sign-in", false)).toEqual({ type: "next" });
  });

  it("lets signed-out visitors reach the email-link callback", () => {
    expect(routeDecision("/auth/callback", false)).toEqual({ type: "next" });
  });

  it("keeps the password reset page for signed-in users", () => {
    expect(routeDecision("/reset-password", true)).toEqual({ type: "next" });
    expect(routeDecision("/reset-password", false)).toEqual({
      type: "redirect",
      to: "/sign-in?next=%2Freset-password",
    });
  });

  it("sends signed-out visitors of app pages to sign-in, remembering where they were", () => {
    expect(routeDecision("/interview", false)).toEqual({
      type: "redirect",
      to: "/sign-in?next=%2Finterview",
    });
    expect(routeDecision("/sessions/123/feedback", false)).toEqual({
      type: "redirect",
      to: "/sign-in?next=%2Fsessions%2F123%2Ffeedback",
    });
  });

  it("sends signed-in visitors of sign-in to the home page", () => {
    expect(routeDecision("/sign-in", true)).toEqual({ type: "redirect", to: "/" });
  });

  it("lets signed-in users through to app pages", () => {
    expect(routeDecision("/interview", true)).toEqual({ type: "next" });
  });
});

describe("safeNextPath", async () => {
  const { safeNextPath } = await import("./routes");

  it("only allows same-site paths", () => {
    expect(safeNextPath("/interview")).toBe("/interview");
    expect(safeNextPath("//evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });

  it("refuses a path a browser would read as another site once it drops tabs and newlines", () => {
    for (const next of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/\t\\evil.com", "/\\evil.com"]) {
      expect(safeNextPath(next)).toBe("/");
    }
    expect(safeNextPath(decodeURIComponent("/%09/evil.com"))).toBe("/");
  });

  it("refuses any control character", () => {
    expect(safeNextPath("/questions\u0000")).toBe("/");
    expect(safeNextPath("/ques\u007ftions")).toBe("/");
  });

  it("keeps an ordinary path with a query string and a fragment", () => {
    expect(safeNextPath("/interview?question=3&mode=voice#top")).toBe("/interview?question=3&mode=voice#top");
  });
});

describe("emailLinkLanding", () => {
  const at = (path: string) => new URL(path, "http://localhost:3000");

  it("forwards a stray one-time code on the site URL to /auth/callback", () => {
    expect(emailLinkLanding(at("/?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f"))).toBe(
      "/auth/callback?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f&next=%2F",
    );
  });

  it("leaves application parameters on other pages alone, even when they look like Supabase's", () => {
    // Supabase only falls back to the site URL, so nothing elsewhere is an email link.
    expect(emailLinkLanding(at("/interview?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f"))).toBeNull();
    expect(emailLinkLanding(at("/interview?error_code=otp_expired"))).toBeNull();
    expect(emailLinkLanding(at("/questions?error_code=quota&error_description=Too+many"))).toBeNull();
  });

  it("leaves a non-UUID code on the site URL alone", () => {
    expect(emailLinkLanding(at("/?code=python"))).toBeNull();
  });

  it("leaves an unknown error code with a description alone on the site URL", () => {
    expect(emailLinkLanding(at("/?error_code=quota&error_description=Too+many"))).toBeNull();
  });

  it("sends an expired or used link's error to sign-in", () => {
    expect(
      emailLinkLanding(
        at("/?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"),
      ),
    ).toBe("/sign-in?error=link");
  });

  it("sends a bare Supabase link error code to sign-in", () => {
    for (const code of [
      "otp_expired",
      "otp_disabled",
      "flow_state_expired",
      "flow_state_not_found",
      "bad_code_verifier",
    ]) {
      expect(emailLinkLanding(at(`/?error_code=${code}`))).toBe("/sign-in?error=link");
    }
  });

  it("prefers the error when a landing has both a code and an error_code", () => {
    expect(
      emailLinkLanding(
        at(
          "/?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f&error=access_denied&error_code=otp_expired&error_description=expired",
        ),
      ),
    ).toBe("/sign-in?error=link");
  });

  it("leaves other pages' own code and error parameters alone", () => {
    expect(emailLinkLanding(at("/questions?code=python"))).toBeNull();
    expect(emailLinkLanding(at("/interview?error_code=mic"))).toBeNull();
  });

  it("leaves /auth/callback and ordinary pages alone", () => {
    expect(emailLinkLanding(at("/auth/callback?code=9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f&next=%2F"))).toBeNull();
    expect(emailLinkLanding(at("/"))).toBeNull();
    expect(emailLinkLanding(at("/questions?track=probability"))).toBeNull();
    expect(emailLinkLanding(at("/?code="))).toBeNull();
  });
});
