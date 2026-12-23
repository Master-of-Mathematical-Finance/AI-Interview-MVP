import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { boardFromTurns } from "@/lib/interview/voice-agent";

import { PointsList } from "./points-list";

const saved = (content: string) =>
  boardFromTurns([{ speaker: "interviewer", kind: "point", content, question_id: "q" }], "q");

describe("a point read back from a saved interview", () => {
  it("shows its code as written, named, and reachable by keyboard", () => {
    const source = 'def f(a):\n    return a < 1 or "<b>$x$</b>"';
    render(<PointsList points={saved(`Compare with $x$\n\`\`\`python\n${source}\n\`\`\``)} />);
    const code = screen.getByRole("group", { name: "Code for key point 1" });
    expect(code.textContent).toBe(source);
    expect(code.querySelector("b, .katex")).toBeNull();
    expect(code).toHaveAttribute("tabindex", "0");
    expect(screen.getByText("Python")).toBeInTheDocument();
    expect(document.querySelector("p .katex")).not.toBeNull();
    expect(document.querySelector("p")).not.toHaveTextContent("def f");
  });

  it("has no code block without code", () => {
    render(<PointsList points={saved("Condition on the first flip")} />);
    expect(screen.getByText("Condition on the first flip")).toBeInTheDocument();
    expect(document.querySelector("pre")).toBeNull();
  });
});
