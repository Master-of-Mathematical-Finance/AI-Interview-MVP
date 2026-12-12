import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { fakeBankApi } from "@/test/fake-bank";

import { QuestionBank } from "./question-bank";

const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() };
let params: { id?: string } = {};
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useParams: () => params,
  useSearchParams: () => search,
}));
vi.mock("@/lib/confetti", () => ({ confetti: vi.fn() }));

async function renderBank(api = fakeBankApi(), ready: string | RegExp = /^\d+ questions?$/) {
  const view = render(
    <ToastProvider>
      <QuestionBank api={api} />
    </ToastProvider>,
  );
  await screen.findByText(ready);
  return { api, ...view };
}

const cards = () => screen.queryAllByRole("article").map((a) => a.getAttribute("aria-label"));
const filters = () => screen.getByRole("complementary", { name: "Filters" });

describe("QuestionBank", () => {
  beforeEach(() => {
    params = {};
    search = new URLSearchParams();
    Object.values(router).forEach((fn) => fn.mockReset());
  });

  it("loads the interview questions and the student's marks", async () => {
    const { api } = await renderBank();
    expect(api.questions).toHaveBeenCalledWith("interview");
    expect(cards()).toHaveLength(4);
    expect(within(filters()).getByText(/\/ 4 solved/)).toBeInTheDocument();
    expect(within(filters()).getByText("25%")).toBeInTheDocument();
  });

  it("filters by topic and firm, shows chips, and resets", async () => {
    await renderBank();
    await userEvent.click(within(filters()).getByRole("checkbox", { name: /Quant/ }));
    expect(screen.getByText("2 questions")).toBeInTheDocument();
    expect(cards()).toEqual(["Price a call option.", "Expected flips until two heads?"]);

    await userEvent.click(within(filters()).getByRole("checkbox", { name: /RBC/ }));
    expect(screen.getByText("1 question")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove filter Quant" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Remove filter Quant" }));
    expect(screen.getByText("2 questions")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getByText("4 questions")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove filter/ })).not.toBeInTheDocument();
  });

  it("filters by status and search text, with an empty state", async () => {
    await renderBank();
    await userEvent.click(within(filters()).getByRole("radio", { name: /Saved/ }));
    expect(cards()).toEqual(["Where are rates going?"]);
    await userEvent.click(within(filters()).getByRole("radio", { name: /All questions/ }));

    await userEvent.type(screen.getByRole("searchbox", { name: "Search questions" }), "zzz");
    expect(await screen.findByText("No questions match these filters")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove filter “zzz”" })).toBeInTheDocument();
  });

  it("finds firms in the firm list", async () => {
    await renderBank();
    await userEvent.type(within(filters()).getByRole("searchbox", { name: "Search firms" }), "td");
    expect(within(filters()).queryByRole("checkbox", { name: /AON/ })).not.toBeInTheDocument();
    expect(within(filters()).getByRole("checkbox", { name: /TD/ })).toBeInTheDocument();
  });

  it("focuses the search box with /", async () => {
    await renderBank();
    fireEvent.keyDown(document.body, { key: "/" });
    expect(screen.getByRole("searchbox", { name: "Search questions" })).toHaveFocus();
  });

  it("marks a question solved through the API and updates the card and counts", async () => {
    const { api } = await renderBank();
    const card = screen.getByRole("article", { name: "Tell me about yourself." });
    await userEvent.click(within(card).getByRole("button", { name: "Mark solved" }));

    expect(api.setMark).toHaveBeenCalledWith("q1", { solved: true });
    expect(within(card).getByRole("button", { name: "Mark solved" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(card).toHaveClass("is-solved");
    expect(within(filters()).getByText("50%")).toBeInTheDocument();
    expect(await screen.findByText("Marked as solved")).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("reverts a mark the API refused and says so", async () => {
    const api = fakeBankApi();
    api.setMark.mockRejectedValueOnce(new Error("offline"));
    await renderBank(api);
    const card = screen.getByRole("article", { name: "Tell me about yourself." });
    await userEvent.click(within(card).getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn't save that/);
    expect(within(card).getByRole("button", { name: "Save" })).toHaveAttribute("aria-pressed", "false");
  });

  it("opens a question from its card", async () => {
    await renderBank();
    await userEvent.click(screen.getByRole("article", { name: "Price a call option." }));
    expect(router.push).toHaveBeenCalledWith("/questions/q2", { scroll: false });
  });

  it("shows the open question with its firm, role and round, and pages through the filtered list", async () => {
    params = { id: "q2" };
    search = new URLSearchParams("topic=quant");
    await renderBank(fakeBankApi(), "2 questions");

    const dialog = screen.getByRole("dialog", { name: "Interview question" });
    expect(within(dialog).getByText("Price a call option.")).toBeInTheDocument();
    expect(within(dialog).getByText("RBC")).toBeInTheDocument();
    expect(within(dialog).getByText("Quant Analyst")).toBeInTheDocument();
    expect(within(dialog).getByText("Superday")).toBeInTheDocument();
    expect(within(dialog).getByText("1 of 2")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Previous question" })).toBeDisabled();

    await userEvent.click(within(dialog).getByRole("button", { name: "Next question" }));
    expect(router.replace).toHaveBeenLastCalledWith("/questions/q4", { scroll: false });

    act(() => {
      fireEvent.keyDown(document.body, { key: "ArrowRight" });
    });
    expect(router.replace).toHaveBeenCalledTimes(2);

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(router.replace).toHaveBeenLastCalledWith("/questions", { scroll: false });
  });

  it("marks the open question solved from the modal", async () => {
    params = { id: "q1" };
    const { api } = await renderBank();
    const dialog = screen.getByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /Mark solved/ }));
    expect(api.setMark).toHaveBeenCalledWith("q1", { solved: true });
    expect(within(dialog).getByRole("button", { name: /Solved/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("practises the open question out loud", async () => {
    params = { id: "q1" };
    await renderBank();
    await userEvent.click(screen.getByRole("button", { name: /Practise out loud/ }));
    expect(router.push).toHaveBeenCalledWith("/interview?practise=q1");
  });

  it("shows an error with a retry when loading fails", async () => {
    const api = fakeBankApi();
    api.questions.mockRejectedValueOnce(new Error("You are signed out."));
    render(
      <ToastProvider>
        <QuestionBank api={api} />
      </ToastProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("You are signed out.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("4 questions")).toBeInTheDocument();
  });
});
