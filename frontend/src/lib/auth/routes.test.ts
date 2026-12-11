import { describe, expect, it } from "vitest";

import { routeDecision } from "./routes";

describe("routeDecision", () => {
  it("lets anyone see the home and sign-in pages", () => {
    expect(routeDecision("/", false)).toEqual({ type: "next" });
    expect(routeDecision("/sign-in", false)).toEqual({ type: "next" });
  });

  it("sends signed-out visitors of app pages to sign-in, remembering where they were", () => {
    expect(routeDecision("/practice", false)).toEqual({
      type: "redirect",
      to: "/sign-in?next=%2Fpractice",
    });
    expect(routeDecision("/sessions/123/feedback", false)).toEqual({
      type: "redirect",
      to: "/sign-in?next=%2Fsessions%2F123%2Ffeedback",
    });
  });

  it("sends signed-in visitors of sign-in to practice", () => {
    expect(routeDecision("/sign-in", true)).toEqual({ type: "redirect", to: "/practice" });
  });

  it("lets signed-in users through to app pages", () => {
    expect(routeDecision("/practice", true)).toEqual({ type: "next" });
  });
});

describe("safeNextPath", async () => {
  const { safeNextPath } = await import("./routes");

  it("only allows same-site paths", () => {
    expect(safeNextPath("/practice")).toBe("/practice");
    expect(safeNextPath("//evil.example")).toBe("/practice");
    expect(safeNextPath("https://evil.example")).toBe("/practice");
    expect(safeNextPath(null)).toBe("/practice");
  });
});
