import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CALL_QUESTIONS } from "@/test/fake-interview";

import { QuestionText } from "./call-parts";

describe("QuestionText", () => {
  it.each(["brainteaser", "interview"] as const)("shows a %s prompt as written, never as markup", (source) => {
    const question = { ...CALL_QUESTIONS[0], source, prompt: "Is a<b>c ever <em>true</em>?" };
    const { container } = render(<QuestionText question={question} />);
    expect(screen.getByText("Is a<b>c ever <em>true</em>?")).toBeInTheDocument();
    expect(container.querySelector("b, em")).toBeNull();
  });
});
