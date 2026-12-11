import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AppNav } from "./app-nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/progress" }));

describe("AppNav", () => {
  it("links the main screens and marks the current one", () => {
    render(<AppNav />);
    expect(screen.getByRole("link", { name: "Practice" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Progress" })).toHaveAttribute("aria-current", "page");
  });
});
