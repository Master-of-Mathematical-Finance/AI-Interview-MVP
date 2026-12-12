import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SiteNav, initials, isCurrent } from "./site-nav";

let pathname = "/";
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push }),
}));
vi.mock("@/lib/supabase/authed-fetch", () => ({
  authedApiFetch: vi.fn().mockResolvedValue([]),
}));

describe("SiteNav", () => {
  beforeEach(() => {
    pathname = "/";
    push.mockReset();
  });

  it("marks the current section with aria-current", () => {
    pathname = "/questions/abc";
    render(<SiteNav account={null} />);

    expect(screen.getByRole("link", { name: "Interview questions" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Mock interview" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("links to sign-in when signed out", () => {
    render(<SiteNav account={null} />);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  });

  it("shows initials and links to Your prep when signed in", () => {
    render(<SiteNav account={{ name: "Alice Chen", email: "alice@mail.utoronto.ca" }} />);
    const account = screen.getByRole("link", { name: "Your prep" });
    expect(account).toHaveAttribute("href", "/account");
    expect(account).toHaveTextContent("AC");
  });

  it("opens the command palette with Ctrl+K and the search button", () => {
    render(<SiteNav account={null} />);
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Search/ }));
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
  });

  it("toggles the mobile menu", () => {
    render(<SiteNav account={null} />);
    const toggle = screen.getByRole("button", { name: "Open menu" });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName("Close menu");
  });
});

describe("nav helpers", () => {
  it("matches a section and its sub-pages only", () => {
    expect(isCurrent("/questions", "/questions")).toBe(true);
    expect(isCurrent("/questions/1", "/questions")).toBe(true);
    expect(isCurrent("/questionsx", "/questions")).toBe(false);
  });

  it("builds initials from the name, or the email when there is none", () => {
    expect(initials("Alice Chen", "a@x.ca")).toBe("AC");
    expect(initials("  ", "bob.lee@mail.utoronto.ca")).toBe("BL");
    expect(initials(null, "carol@utoronto.ca")).toBe("C");
  });
});
