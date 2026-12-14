import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { fakeBankApi } from "@/test/fake-bank";

import { TeaserList } from "./teaser-list";

const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
let params: { id?: string } = {};
vi.mock("next/navigation", () => ({ useRouter: () => router, useParams: () => params }));
vi.mock("@/lib/confetti", () => ({ confetti: vi.fn() }));

function renderTeasers(api = fakeBankApi({ marks: [] })) {
  render(
    <ToastProvider>
      <TeaserList api={api} />
    </ToastProvider>,
  );
  return api;
}

describe("TeaserList", () => {
  beforeEach(() => {
    params = {};
    Object.values(router).forEach((fn) => fn.mockReset());
  });

  it("lists the teasers, numbered, with difficulty and solved count", async () => {
    const api = renderTeasers();
    expect(await screen.findByText("0 of 2 solved")).toBeInTheDocument();
    expect(api.questions).toHaveBeenCalledWith("brainteaser");
    const first = screen.getByRole("link", { name: /The 100 lockers/ });
    expect(first).toHaveAttribute("href", "/brainteasers/t1");
    expect(first).toHaveTextContent("01");
    expect(within(first).getByText("Easy")).toBeInTheDocument();
    expect(within(screen.getByRole("link", { name: /Ants/ })).getByText("Hard")).toBeInTheDocument();
  });

  it("keeps the hint and solution hidden until revealed, and renders maths", async () => {
    params = { id: "t1" };
    renderTeasers();
    const dialog = await screen.findByRole("dialog", { name: "The 100 lockers" });
    expect(dialog.querySelector(".qd__prompt .katex")).not.toBeNull();

    const solutionButton = within(dialog).getByRole("button", { name: /Solution/ });
    const solution = within(dialog).getByText("perfect squares").closest(".reveal__body");
    expect(solutionButton).toHaveAttribute("aria-expanded", "false");
    expect(solution).toHaveAttribute("aria-hidden", "true");
    expect(solution).toHaveAttribute("inert");
    expect(within(dialog).queryByRole("strong")).not.toBeInTheDocument();

    await userEvent.click(solutionButton);
    expect(solutionButton).toHaveAttribute("aria-expanded", "true");
    expect(solution).toHaveAttribute("aria-hidden", "false");
    expect(solution).not.toHaveAttribute("inert");

    const hint = within(dialog)
      .getByText(/How many times/)
      .closest(".reveal__body");
    expect(hint).toHaveAttribute("aria-hidden", "true");
  });

  it("lists the likely follow-ups, with maths", async () => {
    params = { id: "t1" };
    renderTeasers();
    const dialog = await screen.findByRole("dialog", { name: "The 100 lockers" });
    const list = within(dialog).getByText("Likely follow-ups").nextElementSibling as HTMLElement;
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toHaveLength(2);
    expect(within(list).getByText("Which lockers were toggled exactly twice?")).toBeInTheDocument();
    expect(list.querySelector(".katex")).not.toBeNull();
  });

  it("hides follow-ups when a teaser has none", async () => {
    params = { id: "t2" };
    renderTeasers();
    const dialog = await screen.findByRole("dialog", { name: "Ants on a triangle" });
    expect(within(dialog).queryByText("Likely follow-ups")).not.toBeInTheDocument();
  });

  it("marks a teaser solved and updates the count", async () => {
    params = { id: "t2" };
    const api = renderTeasers();
    const dialog = await screen.findByRole("dialog", { name: "Ants on a triangle" });
    await userEvent.click(within(dialog).getByRole("button", { name: /Mark solved/ }));
    expect(api.setMark).toHaveBeenCalledWith("t2", { solved: true });
    expect(screen.getByText("1 of 2 solved")).toBeInTheDocument();
    expect(within(dialog).getByText("2 of 2")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Previous question" })).toBeEnabled();
  });
});
