import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CALL_QUESTIONS, FEEDBACK } from "@/test/fake-interview";

import { InterviewSummary } from "./interview-summary";

function renderSummary(overrides: Partial<Parameters<typeof InterviewSummary>[0]> = {}) {
  const props = {
    feedback: FEEDBACK,
    questions: CALL_QUESTIONS,
    answers: { q1: "I led a project at my internship.", q2: "Use Black-Scholes." },
    label: "Mixed",
    seconds: 312,
    onRetry: vi.fn(),
    onNew: vi.fn(),
    ...overrides,
  };
  render(<InterviewSummary {...props} />);
  return props;
}

const row = (n: string) => screen.getByText(n, { selector: ".n" }).closest("details")!;

describe("InterviewSummary", () => {
  it("shows the overall score, verdict, counts and AI summary", () => {
    renderSummary();
    expect(screen.getByText("7.4")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
    expect(screen.getByText("2 answered of 3 · 5:12 total")).toBeInTheDocument();
    expect(screen.getByText(FEEDBACK.summary)).toBeInTheDocument();
    expect(screen.getByText("Practise quantifying results.")).toBeInTheDocument();
  });

  it("averages each sub-score over the scored answers", () => {
    renderSummary();
    const metrics = [...document.querySelectorAll(".sum-rubric .metric")].map((m) => m.textContent);
    expect(metrics).toEqual(["7.5Content", "7.5Structure", "7.5Delivery", "8.0Concision"]);
  });

  it("gives full feedback on each answer: rubric, STAR, notes and model answer", () => {
    renderSummary();
    const first = within(row("01"));
    expect(row("01")).toHaveAttribute("open");
    expect(first.getByText("I led a project at my internship.")).toBeInTheDocument();
    expect(first.getByText("7 words · graded by OpenAI")).toBeInTheDocument();
    expect([...row("01").querySelectorAll(".rubric__row")].map((r) => r.textContent)).toEqual([
      "Content7.0",
      "Structure8.0",
      "Delivery6.5",
      "Concision7.5",
    ]);
    expect(first.getByText("STAR breakdown")).toBeInTheDocument();
    expect(first.getByText("No numbers.")).toBeInTheDocument();
    expect(first.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      expect.arrayContaining(["Clear situation.", "You said I, not we.", "Give the result a number."]),
    );
    // The model answer keeps safe formatting only.
    expect(first.getByText("result").tagName).toBe("STRONG");
  });

  it("marks unanswered questions as skipped", () => {
    renderSummary();
    expect(row("03")).toHaveAttribute("data-skipped");
    expect(within(row("03")).getByText("Skipped")).toBeInTheDocument();
    expect(within(row("03")).getByText("—")).toBeInTheDocument();
  });

  it("offers the same questions again or a new interview", async () => {
    const props = renderSummary();
    await userEvent.click(screen.getByRole("button", { name: /Same questions/ }));
    await userEvent.click(screen.getByRole("button", { name: /New interview/ }));
    expect(props.onRetry).toHaveBeenCalled();
    expect(props.onNew).toHaveBeenCalled();
  });
});
