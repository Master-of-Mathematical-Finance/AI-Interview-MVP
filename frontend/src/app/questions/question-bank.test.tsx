import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { fakeBankApi, question } from "@/test/fake-bank";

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

  it("shows the first letter of a firm without a logo", async () => {
    const questions = [
      question({ id: "a", firm: "citadel", prompt: "One?" }),
      question({ id: "b", firm: "Élan Capital", prompt: "Two?" }),
      question({ id: "c", firm: "RBC", prompt: "Three?" }),
      question({ id: "d", firm: "PIMCO", prompt: "Four?" }),
      question({ id: "e", firm: "TDK", prompt: "Five?" }),
    ];
    const { container } = await renderBank(fakeBankApi({ interview: questions }));
    const letters = container.querySelectorAll("h2 .firm-logo--text");
    expect([...letters].map((l) => l.textContent)).toEqual(["C", "É", "P", "T"]);
  });

  it("shows a question added since the bank was last open, without a refresh", async () => {
    const api = fakeBankApi({ interview: [question({ id: "a", firm: "RBC", prompt: "One?" })] });
    // Next.js keeps a page the student leaves in a hidden Activity.
    const page = (mode: "visible" | "hidden") => (
      <ToastProvider>
        <Activity mode={mode}>
          <QuestionBank api={api} />
        </Activity>
      </ToastProvider>
    );
    const { rerender } = render(page("visible"));
    await screen.findByText("1 question");
    rerender(page("hidden"));
    api.questions.mockResolvedValue([
      question({ id: "a", firm: "RBC", prompt: "One?" }),
      question({ id: "b", firm: "Zebra Capital", prompt: "Two?" }),
    ]);
    rerender(page("visible"));
    expect(await screen.findByRole("article", { name: "Two?" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: /Zebra Capital/ })).toBeInTheDocument();
  });

  it("shows a question's maths and line breaks, and leaves amounts of money alone", async () => {
    const prompt = "Flips until $HH$?\nIt costs $110 for $12 back.";
    params = { id: "a" };
    await renderBank(fakeBankApi({ interview: [question({ id: "a", firm: "RBC", prompt })] }));
    const shown = screen.getByRole("dialog").querySelector(".qd__prompt");
    const title = document.querySelector(".qcard__title");
    for (const element of [shown, title]) {
      expect(element?.querySelectorAll(".katex")).toHaveLength(1);
      expect(element).toHaveTextContent("It costs $110 for $12 back.");
    }
    expect(shown).toHaveStyle({ whiteSpace: "pre-line" });
  });

  it("names each firm once, and only what differs on its questions", async () => {
    const shared = { firm: "BMO", role: "Quant Analyst" };
    const questions = [
      question({ id: "a", ...shared, round: "Round 1", prompt: "One?" }),
      question({ id: "b", ...shared, round: "Superday", prompt: "Two?" }),
      question({ id: "c", firm: "TD", role: "Trader", round: "Superday", prompt: "Three?", topic: "markets" }),
    ];
    await renderBank(fakeBankApi({ interview: questions }));
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.map((h) => h.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      expect.stringMatching(/BMO Quant Analyst$/),
      expect.stringMatching(/TD Trader · Superday$/),
    ]);
    expect(screen.getAllByRole("article").map((card) => card.textContent)).toEqual([
      "One?QuantRound 1",
      "Two?QuantSuperday",
      "Three?Markets",
    ]);

    // By topic the firms alternate: each question says its own.
    await userEvent.click(screen.getByRole("combobox", { name: "Sort" }));
    await userEvent.click(screen.getByRole("option", { name: "By topic" }));
    expect(screen.queryAllByRole("heading", { level: 2 })).toEqual([]);
    expect(screen.getByRole("article", { name: "Three?" })).toHaveTextContent("TD · Trader · Superday");
  });

  it("keeps the coloured topic tag on every question", async () => {
    await renderBank();
    const tags = [...document.querySelectorAll(".qcard .tag--topic")].map((t) => t.getAttribute("data-topic"));
    expect(tags).toEqual(["behavioral", "quant", "markets", "quant"]);
  });

  it("cuts a long question to two light lines in the list, and shows all of it once opened", async () => {
    const css = document.createElement("style");
    css.textContent = readFileSync("src/app/superday.css", "utf8");
    document.head.append(css);
    const prompt = `${"A very long question. ".repeat(30)}The end?`;
    const long = question({ id: "long", prompt });
    const { api, rerender } = await renderBank(fakeBankApi({ interview: [long] }), "1 question");
    const title = document.querySelector(".qcard__title")!;
    const { fontWeight, overflow } = getComputedStyle(title);
    expect({ fontWeight, overflow }).toEqual({ fontWeight: "400", overflow: "hidden" });
    expect(css.textContent).toMatch(/\.qcard__title \{[^}]*-webkit-line-clamp: 2;/);
    css.remove();

    router.push.mockImplementation((url: string) => (params = { id: url.split("/").pop() }));
    await userEvent.click(title);
    rerender(
      <ToastProvider>
        <QuestionBank api={api} />
      </ToastProvider>,
    );
    expect(within(screen.getByRole("dialog")).getByText(/The end\?$/)).toBeInTheDocument();
  });

  it("keeps the rows close together", async () => {
    await renderBank();
    const css = readFileSync("src/app/superday.css", "utf8");
    // Rows of one panel, not cards with a gap.
    expect(document.querySelectorAll(".q-group__list")).toHaveLength(3);
    expect(css).toMatch(/\.qcard \{[^}]*padding: 12px /);
    expect(css).toMatch(/\.qcard \+ \.qcard \{\s*border-top: 1px/);
  });

  it("lets the page scroll on from the filters, which stay beside the questions", () => {
    const css = readFileSync("src/app/superday.css", "utf8");
    const filters = /\n\.bank__filters \{[^}]*\}/.exec(css)![0];
    expect(filters).not.toContain("overscroll-behavior");
    // Still in place, with a long firm list scrolling inside the panel.
    expect(filters).toContain("position: sticky;");
    expect(filters).toContain("overflow-y: auto;");
    // The pop-up keeps its scrolling to itself.
    expect(css).toMatch(/\n\.modal__scroll \{[^}]*overscroll-behavior: contain;/);
  });

  it("nothing shows through the top bar", () => {
    const nav = /\n\.nav \{[^}]*\}/.exec(readFileSync("src/app/superday.css", "utf8"))![0];
    expect(nav).toContain("background: var(--bg);");
    expect(nav).not.toMatch(/transparent\)|backdrop-filter/);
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
    expect(within(card).getByRole("button", { name: "Mark solved" })).toHaveAttribute("aria-pressed", "true");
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
