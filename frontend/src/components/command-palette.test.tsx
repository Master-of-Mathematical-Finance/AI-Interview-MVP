import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BankQuestion } from "@/lib/bank";

import { CommandPalette, matches, paletteGroups } from "./command-palette";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/supabase/authed-fetch", () => ({ authedApiFetch: vi.fn() }));

const QUESTIONS = [
  {
    id: "q1",
    slug: "iq-rbc-001",
    source: "interview",
    topic: "markets",
    prompt: "Walk me through a bond's duration.",
    title: null,
    firm: "RBC",
    role: "Trading",
    round: "First",
  },
  {
    id: "t1",
    slug: "bt-001",
    source: "brainteaser",
    topic: "brainteasers",
    prompt: "Three ants sit on a triangle…",
    title: "Ants on a triangle",
    firm: null,
    role: null,
    round: null,
  },
] as unknown as BankQuestion[];

describe("CommandPalette", () => {
  beforeEach(() => push.mockReset());

  it("filters pages as you type and opens the chosen one with Enter", async () => {
    const onClose = vi.fn();
    render(<CommandPalette signedIn={false} onClose={onClose} />);
    const input = screen.getByRole("combobox");
    expect(input).toHaveFocus();

    await userEvent.type(input, "brain");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Brain teasers"]);

    await userEvent.keyboard("{Enter}");
    expect(onClose).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/brainteasers");
  });

  it("moves through results with the arrow keys", async () => {
    render(<CommandPalette signedIn={false} onClose={vi.fn()} />);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(push).toHaveBeenCalledWith("/questions");
  });

  it("closes on Escape and on the backdrop", async () => {
    const onClose = vi.fn();
    const { container } = render(<CommandPalette signedIn={false} onClose={onClose} />);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(container.querySelector(".palette__backdrop") as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("searches the question bank only when signed in", async () => {
    const load = vi.fn().mockResolvedValue(QUESTIONS);
    const { unmount } = render(
      <CommandPalette signedIn={false} onClose={vi.fn()} loadQuestions={load} />,
    );
    expect(load).not.toHaveBeenCalled();
    unmount();

    render(<CommandPalette signedIn onClose={vi.fn()} loadQuestions={load} />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    await userEvent.type(screen.getByRole("combobox"), "rbc");
    await userEvent.click(await screen.findByText("Walk me through a bond's duration."));
    expect(push).toHaveBeenCalledWith("/questions/q1");
  });

  it("says when nothing matches", async () => {
    render(<CommandPalette signedIn={false} onClose={vi.fn()} />);
    await userEvent.type(screen.getByRole("combobox"), "zzzz");
    expect(screen.getByText("No results")).toBeInTheDocument();
  });
});

describe("palette search", () => {
  it("needs every word, in any order and case", () => {
    expect(matches("teasers BRAIN", "Brain teasers")).toBe(true);
    expect(matches("brain quiz", "Brain teasers")).toBe(false);
  });

  it("groups pages and questions, and sends brain teasers to their own page", () => {
    const groups = paletteGroups("ants", QUESTIONS);
    expect(groups).toEqual([
      ["Questions", [expect.objectContaining({ label: "Ants on a triangle", href: "/brainteasers/t1" })]],
    ]);
  });
});
