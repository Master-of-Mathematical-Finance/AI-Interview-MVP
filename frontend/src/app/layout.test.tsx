import { describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => {
  const font = (variable: string) => () => ({ variable: `${variable}-class`, className: "", style: {} });
  return {
    Fraunces: font("display"),
    Geist: font("ui"),
    Geist_Mono: font("mono"),
  };
});

import RootLayout from "./layout";

describe("RootLayout", () => {
  it("exposes the display, UI and mono font variables on <html>", () => {
    const html = RootLayout({ children: null, params: Promise.resolve({}) } as LayoutProps<"/">);

    expect(html.props.className.split(" ")).toEqual(["display-class", "ui-class", "mono-class"]);
    expect(html.props.lang).toBe("en");
  });
});
