import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { QuestionScore } from "@/lib/interview/api";
import { CALL_QUESTIONS, FEEDBACK } from "@/test/fake-interview";

import { InterviewSummary } from "./interview-summary";
import { SavedAnswers } from "./saved-answers";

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
    expect(document.querySelector(".sum-head .ring")).toHaveTextContent("74/100");
    expect(screen.getByRole("heading", { name: "Strong answer" })).toBeInTheDocument();
    expect(screen.getByText("2 answered of 3 · 5:12 total")).toBeInTheDocument();
    expect(screen.getByText(FEEDBACK.summary)).toBeInTheDocument();
    expect(screen.getByText("Practise quantifying results.")).toBeInTheDocument();
  });

  it("averages each sub-score over the scored answers", () => {
    renderSummary();
    const metrics = [...document.querySelectorAll(".sum-rubric .metric")].map((m) => m.textContent);
    expect(metrics).toEqual(["75Content", "75Structure", "75Delivery", "80Concision"]);
  });

  it("gives full feedback on each answer: rubric, STAR, notes and model answer", () => {
    renderSummary();
    const first = within(row("01"));
    expect(row("01")).toHaveAttribute("open");
    expect(first.getByText("I led a project at my internship.")).toBeInTheDocument();
    expect(first.getByText("7 words · graded by OpenAI")).toBeInTheDocument();
    expect([...row("01").querySelectorAll(".rubric__row")].map((r) => r.textContent)).toEqual([
      "Content70",
      "Structure80",
      "Delivery65",
      "Concision75",
    ]);
    const bars = [...row("01").querySelectorAll<HTMLElement>(".rubric__bar span")].map((bar) => bar.style.width);
    expect(bars).toEqual(["70%", "80%", "65%", "75%"]);
    expect(first.getByText("STAR breakdown")).toBeInTheDocument();
    expect(first.getByText("No numbers.")).toBeInTheDocument();
    expect(first.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      expect.arrayContaining(["Clear situation.", "You said I, not we.", "Give the result a number."]),
    );
    // The model answer keeps safe formatting only.
    expect(first.getByText("result").tagName).toBe("STRONG");
  });

  it("lists amounts with their dollar signs, in the report and before it", () => {
    const questions = [{ ...CALL_QUESTIONS[0], title: null, prompt: "It drops from $30 to $20. Is $X$ up?" }];
    renderSummary({ questions });
    expect(row("01").querySelector("summary")).toHaveTextContent("It drops from $30 to $20. Is X up?");
    const { container } = render(<SavedAnswers questions={questions} answers={{}} boards={{}} />);
    expect(container.querySelector("summary")).toHaveTextContent("It drops from $30 to $20. Is X up?");
  });

  it("marks unanswered questions as skipped", () => {
    renderSummary();
    expect(row("03")).toHaveAttribute("data-skipped");
    expect(within(row("03")).getByText("Skipped")).toBeInTheDocument();
    expect(within(row("03")).getByText("—")).toBeInTheDocument();
  });

  /** A question the student didn't answer, as reports list it since #180. */
  const unanswered = (question_id: string, topic: string): QuestionScore => ({
    question_id,
    topic,
    score: 0,
    strengths: "",
    improvements: "",
    model_answer: "<p>The <em>median</em>.</p>",
    answered: false,
    help_given: false,
  });
  const [first, second] = FEEDBACK.question_scores;

  it("shows a question listed as not answered without a score, and doesn't count it", async () => {
    renderSummary({
      feedback: { ...FEEDBACK, question_scores: [{ ...first, answered: true }, second, unanswered("q5", "quant")] },
      // Said on an earlier visit: the report has the last word.
      answers: { q1: "I led a project.", q5: "Hm." },
    });
    expect(screen.getByText("2 answered of 3 · 5:12 total")).toBeInTheDocument();
    expect(within(row("03")).getByText("Not answered")).toBeInTheDocument();
    expect(within(row("03")).getByText("—")).toBeInTheDocument();
    expect(within(row("03")).queryByText("0")).not.toBeInTheDocument();
    const metrics = [...document.querySelectorAll(".sum-rubric .metric")].map((m) => m.textContent);
    expect(metrics[0]).toBe("75Content");
    // Its model answer can still be opened.
    expect(row("03")).not.toHaveAttribute("open");
    await userEvent.click(within(row("03")).getByText("Not answered"));
    expect(row("03")).toHaveAttribute("open");
    expect(within(row("03")).getByText("Model answer")).toBeInTheDocument();
    expect(within(row("03")).getByText("median")).toBeInTheDocument();
    expect(within(row("03")).queryByText("Your answer")).not.toBeInTheDocument();
  });

  it("says where the interviewer explained the answer", () => {
    renderSummary({
      feedback: {
        ...FEEDBACK,
        question_scores: [first, { ...second, help_given: true }, { ...unanswered("q5", "quant"), help_given: true }],
      },
    });
    expect(within(row("01")).queryByText(/interviewer explained/)).not.toBeInTheDocument();
    expect(
      within(row("02")).getByText("The interviewer explained the answer · State the assumptions."),
    ).toBeInTheDocument();
    expect(within(row("02")).getByText("80", { selector: ".score-badge" })).toHaveClass("good");
    expect(within(row("03")).getByText("The interviewer explained the answer · Not answered")).toBeInTheDocument();
  });

  it("says so when nothing was answered, with no score or verdict", () => {
    renderSummary({
      feedback: {
        ...FEEDBACK,
        overall_score: 0,
        summary: "You didn't answer any questions.",
        question_scores: CALL_QUESTIONS.map((q) => unanswered(q.id, q.topic)),
      },
      answers: {},
    });
    expect(screen.getByRole("heading", { name: "No questions answered" })).toBeInTheDocument();
    expect(screen.getByText("0 answered of 3 · 5:12 total")).toBeInTheDocument();
    expect(screen.getByText("You didn't answer any questions.")).toBeInTheDocument();
    expect(document.querySelector(".ring")).not.toBeInTheDocument();
    expect(document.querySelector(".ring, .sum-rubric")).toBeNull();
    expect(screen.getAllByText("Not answered")).toHaveLength(3);
  });

  it("offers the same questions again or a new interview", async () => {
    const props = renderSummary();
    await userEvent.click(screen.getByRole("button", { name: /Same questions/ }));
    await userEvent.click(screen.getByRole("button", { name: /New interview/ }));
    expect(props.onRetry).toHaveBeenCalled();
    expect(props.onNew).toHaveBeenCalled();
  });

  it("shows each question's hints and key points, and practises it again", async () => {
    const onPractise = vi.fn();
    const boards = {
      q1: [
        { key: "h", kind: "hint" as const, text: "Lead with your role" },
        { key: "p", kind: "point" as const, text: "Action: split the work" },
      ],
      q5: [{ key: "p", kind: "point" as const, text: "Average the faces: $3.5$" }], // skipped, but explained
    };
    renderSummary({ boards, onPractise });
    const first = within(row("01"));
    expect(first.getByText("Lead with your role").closest("li")).toHaveTextContent("Hint 1: Lead with your role");
    expect(first.getByText("Action: split the work").closest("li")).toHaveTextContent("Key point 1:");
    await userEvent.click(row("03").querySelector("summary")!);
    expect(row("03").querySelector(".katex")).toBeInTheDocument();
    await userEvent.click(within(row("03")).getByRole("button", { name: /Practise again/ }));
    expect(onPractise).toHaveBeenCalledWith("q5");
    // A question with no points looks as it did.
    expect(within(row("02")).queryByText("From the board")).not.toBeInTheDocument();
    expect(within(row("02")).queryByRole("button", { name: /Practise again/, hidden: true })).not.toBeInTheDocument();
  });
});
