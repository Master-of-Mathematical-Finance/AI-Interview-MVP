import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import type { ContributeApi } from "@/lib/account-api";

import { ContributeForm, cohortsFor, toSubmission } from "./contribute-form";
import ContributePage from "./page";

function fakeContributeApi(overrides: Partial<ContributeApi> = {}) {
  return {
    firms: vi.fn(async () => ["RBC", "TD Securities"]),
    submit: vi.fn(async () => ({ id: "sub1", status: "accepted" as const, created_at: "" })),
    ...overrides,
  } satisfies ContributeApi;
}

const renderForm = (api = fakeContributeApi()) => {
  render(
    <ToastProvider>
      <ContributeForm api={api} />
    </ToastProvider>,
  );
  return api;
};

const field = (name: string) => screen.getByLabelText(new RegExp(`^${name}`), { selector: "input, textarea" });
const year = new Date().getFullYear();

async function fillRequired() {
  await userEvent.type(field("Short title"), "Two heads");
  await userEvent.type(field("The question"), "Expected flips until $HH$?");
  await userEvent.type(field("Firm"), "RBC");
}

describe("ContributeForm", () => {
  it("flags missing required fields instead of submitting", async () => {
    const api = renderForm();
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));

    expect(await screen.findByText("Fill in the required fields first")).toBeInTheDocument();
    expect(screen.getAllByText("Required")).toHaveLength(3);
    expect(field("Short title")).toHaveAttribute("aria-invalid", "true");
    expect(field("Short title")).toHaveFocus();
    expect(api.submit).not.toHaveBeenCalled();

    await userEvent.type(field("Short title"), "x");
    expect(screen.getAllByText("Required")).toHaveLength(2);
  });

  it("starts with this year and the newest cohort", () => {
    renderForm();
    expect(field("Year asked")).toHaveValue(year);
    expect(screen.getByRole("combobox", { name: "Your cohort" })).toHaveTextContent(cohortsFor(year)[0]);
  });

  it("suggests firms from the question bank", async () => {
    renderForm();
    await userEvent.type(field("Firm"), "td");
    await userEvent.click(await screen.findByRole("option", { name: "TD Securities" }));
    expect(field("Firm")).toHaveValue("TD Securities");
  });

  it("sends a firm that isn't in the list", async () => {
    const api = renderForm();
    await fillRequired();
    await userEvent.clear(field("Firm"));
    await userEvent.type(field("Firm"), "Jane Street");
    await userEvent.click(screen.getByRole("option", { name: 'Add "Jane Street"' }));
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));
    await waitFor(() => expect(api.submit).toHaveBeenCalledWith(expect.objectContaining({ firm: "Jane Street" })));
  });

  it("doesn't send a question without a firm", async () => {
    const api = renderForm();
    await fillRequired();
    await userEvent.clear(field("Firm"));
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));
    expect(field("Firm")).toBeInvalid();
    expect(field("Firm")).toHaveFocus();
    expect(api.submit).not.toHaveBeenCalled();
  });

  it("previews the question in the modal", async () => {
    renderForm();
    await fillRequired();
    await userEvent.type(field("Follow-up questions"), "What about HT?");
    await userEvent.click(screen.getByRole("button", { name: /Preview/ }));

    const dialog = await screen.findByRole("dialog", { name: "Two heads" });
    expect(within(dialog).getByText("Behavioural")).toBeInTheDocument();
    expect(within(dialog).getByText("RBC")).toBeInTheDocument();
    expect(within(dialog).getByText("Likely follow-ups")).toBeInTheDocument();
    expect(within(dialog).getByText("What about HT?")).toBeInTheDocument();
  });

  it("submits to the API, thanks the student and clears the form", async () => {
    const api = renderForm();
    await fillRequired();
    await userEvent.click(screen.getByRole("combobox", { name: "Topic" }));
    await userEvent.click(screen.getByRole("option", { name: "Quant" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Difficulty" }));
    await userEvent.click(screen.getByRole("option", { name: "Hard" }));
    await userEvent.type(field("Follow-up questions"), "What about HT?{Enter}{Enter}And THH?");
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));

    await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
    expect(api.submit).toHaveBeenCalledWith({
      title: "Two heads",
      prompt: "Expected flips until $HH$?",
      topic: "quant",
      firm: "RBC",
      role: null,
      round: null,
      difficulty: "hard",
      solution: null,
      follow_ups: ["What about HT?", "And THH?"],
      year_asked: year,
      cohort: cohortsFor(year)[0],
    });
    expect(await screen.findByText(/Your question is in the bank for every student to see/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your question" })).toHaveAttribute("href", "/questions/sub1");
    expect(field("Short title")).toHaveValue("");
  });

  it("offers a new firm for the next question", async () => {
    // The list asked for first arrives last.
    let first: (firms: string[]) => void = () => {};
    const firms = vi.fn(() => new Promise<string[]>((resolve) => (first = resolve)));
    renderForm(fakeContributeApi({ firms }));
    const answerFirst = first;
    await fillRequired();
    firms.mockResolvedValue(["Jane Street", "RBC"]);
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));
    await screen.findByRole("link", { name: "Open your question" });
    await userEvent.click(field("Firm"));
    expect(await screen.findByRole("option", { name: "Jane Street" })).toBeInTheDocument();
    await act(async () => answerFirst(["RBC"]));
    expect(screen.getByRole("option", { name: "Jane Street" })).toBeInTheDocument();
  });

  it("says who sees what: the question, but not the name, the cohort or the answer", async () => {
    render(ContributePage());
    expect(screen.getByText(/It joins the question bank at once, for every student to see/)).toBeInTheDocument();
    expect(screen.getByText(/Your name and cohort aren't shown/)).toBeInTheDocument();
    expect(screen.getByText(/other students don't see it/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/for review|reviewed|review queue/i);
    await fillRequired();
    await userEvent.type(field("Your answer"), "Six.");
    await userEvent.click(screen.getByRole("button", { name: /Preview/ }));
    expect(await screen.findByRole("dialog")).not.toHaveTextContent("Six.");
  });

  it.each([
    [409, "This question is already in the bank for this firm."],
    [429, "You can add 10 questions a day. Try again later."],
  ])("says why a question wasn't added (%i), and keeps what was typed", async (status, message) => {
    renderForm(fakeContributeApi({ submit: vi.fn(async () => Promise.reject(new ApiError(status, message))) }));
    await fillRequired();
    await userEvent.type(field("Your answer"), "Six.");
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(field("Short title")).toHaveValue("Two heads");
    expect(field("The question")).toHaveValue("Expected flips until $HH$?");
    expect(field("Firm")).toHaveValue("RBC");
    expect(field("Your answer")).toHaveValue("Six.");
    expect(screen.queryByRole("link", { name: "Open your question" })).not.toBeInTheDocument();
  });

  it("keeps the form when submitting fails", async () => {
    renderForm(fakeContributeApi({ submit: vi.fn(async () => Promise.reject(new ApiError(500, "down"))) }));
    await fillRequired();
    await userEvent.click(screen.getByRole("button", { name: /Add to the question bank/ }));
    expect(await screen.findByText(/Your question wasn't added/)).toBeInTheDocument();
    expect(field("Short title")).toHaveValue("Two heads");
  });

  it("maps the form to the API's shape", () => {
    const input = toSubmission(
      {
        title: " T ",
        prompt: " P ",
        topic: "coding",
        firm: " TD ",
        role: "",
        round: "Superday",
        difficulty: "",
        solution: " ",
        followUps: "\n a \n\n b ",
        year: "2024",
        cohort: "MMF ’26",
      },
      2026,
    );
    expect(input).toMatchObject({
      title: "T",
      prompt: "P",
      firm: "TD",
      role: null,
      round: "Superday",
      difficulty: null,
      solution: null,
      follow_ups: ["a", "b"],
      year_asked: 2024,
    });
    expect(cohortsFor(2026)).toEqual(["MMF ’27", "MMF ’26", "MMF ’25", "MMF ’24"]);
    // An untouched year is this year; a cleared one is left out.
    const base = {
      title: "T",
      prompt: "P",
      topic: "quant",
      firm: "F",
      role: "",
      round: "",
      difficulty: "",
      solution: "",
      followUps: "",
      cohort: "",
    };
    expect(toSubmission({ ...base, year: null }, 2026).year_asked).toBe(2026);
    expect(toSubmission({ ...base, year: "" }, 2026).year_asked).toBeNull();
  });
});
