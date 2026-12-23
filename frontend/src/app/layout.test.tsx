import { Analytics } from "@vercel/analytics/next";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import RootLayout from "./layout";

vi.mock("next/font/google", () => ({ IBM_Plex_Sans: () => ({ variable: "font-plex" }) }));
vi.mock("@/lib/auth/current-account", () => ({ currentAccount: async () => null }));

function elements(node: ReactNode): ReactElement<{ children?: ReactNode; suppressHydrationWarning?: boolean }>[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return [];
    return [child, ...elements(child.props.children)];
  });
}

describe("RootLayout", () => {
  it("ignores hydration differences on <body> itself, and nowhere else (#183)", () => {
    const all = elements(RootLayout({ children: <p>Page</p>, params: Promise.resolve({}) }));
    expect(all.map((e) => e.type)).toEqual(expect.arrayContaining(["html", "body", "main", "p"]));
    expect(all.filter((e) => e.props.suppressHydrationWarning).map((e) => e.type)).toEqual(["body"]);
  });

  it("counts visits with Vercel Web Analytics on every page, once", () => {
    const all = elements(RootLayout({ children: <p>Page</p>, params: Promise.resolve({}) }));
    expect(all.filter((e) => e.type === Analytics)).toHaveLength(1);
  });
});
