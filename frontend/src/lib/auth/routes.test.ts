import { describe, expect, it } from "vitest";

import { routeDecision } from "./routes";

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
});
