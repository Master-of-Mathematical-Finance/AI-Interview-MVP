import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CALL_QUESTIONS } from "@/test/fake-interview";

import { QuestionRail, QuestionText } from "./call-parts";

describe("QuestionText", () => {
  it.each(["brainteaser", "interview"] as const)("shows a %s prompt as written, never as markup", (source) => {
    const question = { ...CALL_QUESTIONS[0], source, prompt: "Is a<b>c ever <em>true</em>?" };
    const { container } = render(<QuestionText question={question} />);
    expect(screen.getByText("Is a<b>c ever <em>true</em>?")).toBeInTheDocument();
    expect(container.querySelector("b, em")).toBeNull();
  });
});

describe("QuestionRail", () => {
  it("lists amounts with their dollar signs", () => {
    const questions = [{ ...CALL_QUESTIONS[0], title: null, prompt: "It drops from $30 to $20. Is $X$ up?" }];
    const call = { current: 0, answers: [], seen: [0], finished: false };
    render(<QuestionRail questions={questions} call={call} elapsed={0} label="Mixed" onPick={vi.fn()} />);
    expect(screen.getByText("It drops from $30 to $20. Is X up?")).toBeInTheDocument();
  });
});
