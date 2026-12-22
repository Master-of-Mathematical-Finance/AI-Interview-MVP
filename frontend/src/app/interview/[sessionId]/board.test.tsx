import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BoardPoint } from "@/lib/interview/voice-agent";

import { Board } from "./board";

const point = (text: string, kind: BoardPoint["kind"] = "point"): BoardPoint => ({ key: text, kind, text });
const base = { points: [] as BoardPoint[], behavioral: false, said: "", onHint: () => {} };

afterEach(() => vi.unstubAllGlobals());

describe("the board", () => {
  it("says what will appear, and how to ask for a hint, until there is a point", () => {
    const { rerender } = render(<Board {...base} />);
    expect(screen.getByText(/hints and key points appear here/)).toHaveTextContent(/Ask for a hint out loud, or press/);
    rerender(<Board {...base} points={[point("One")]} />);
    expect(screen.queryByText(/hints and key points appear here/)).not.toBeInTheDocument();
  });

  it("tells hints from key points, in looks and in words, and renders maths", () => {
    const { container } = render(<Board {...base} points={[point("Try $n = 1$", "hint"), point("Then add up")]} />);
    const [hint, step] = screen.getAllByRole("listitem");
    expect(hint).toHaveClass("board__item--hint");
    expect(hint).toHaveTextContent(/^Hint 1: Try/);
    expect(step).toHaveClass("board__item--point");
    expect(step).toHaveTextContent(/Key point 1: Then add up/);
    expect(container.querySelector(".board__item--hint math")).not.toBeNull();
  });

  it("puts a behavioural question's points under Situation, Task, Action and Result", () => {
    const points = [
      point("Situation: a tight deadline"),
      point("Result: saved $2$ days"),
      point("Keep it short", "hint"),
      point("Action: I split the work"),
    ];
    render(<Board {...base} behavioral points={points} />);
    const part = (name: RegExp) => screen.getByRole("heading", { name }).closest("li")!;
    expect(within(part(/^Situation/)).getByText("A tight deadline")).toBeInTheDocument();
    expect(within(part(/^Result/)).getByText(/^Saved/)).toBeInTheDocument();
    expect(within(part(/^Action/)).getByText("I split the work")).toBeInTheDocument();
    expect(within(part(/^Task/)).getByText("Your responsibility, or the goal.")).toBeInTheDocument();
    expect(screen.getByText("Keep it short").closest(".board__star")).toBeNull(); // it names no part
  });

  it("announces a new point briefly, and not the ones that were there", () => {
    const { rerender } = render(<Board {...base} points={[point("One")]} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    rerender(<Board {...base} points={[point("One"), point("Two")]} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Key point 2 is on the board\.$/);
    // A changed text each time: the same one again isn't read out.
    rerender(<Board {...base} points={[point("One"), point("Two"), point("Three", "hint")]} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Hint 1 is/);
    rerender(<Board {...base} points={[point("One"), point("Two"), point("Three", "hint"), point("Four", "hint")]} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Hint 2 is/);
  });

  it("brings a new point into view, without gliding when motion is reduced", () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      const { rerender } = render(<Board {...base} points={[point("One")]} />);
      expect(scrolled).not.toHaveBeenCalled();
      rerender(<Board {...base} points={[point("One"), point("Two")]} />);
      expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest", behavior: "smooth" });
      expect(scrolled.mock.contexts.at(-1)).toHaveTextContent(/Two/);
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      rerender(<Board {...base} points={[point("One"), point("Two"), point("Three")]} />);
      expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest", behavior: "auto" });
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("asks for a hint with the keyboard, and has no button without a live interviewer", async () => {
    const onHint = vi.fn();
    const { rerender } = render(<Board {...base} onHint={onHint} />);
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Show hint" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onHint).toHaveBeenCalledTimes(1);
    rerender(<Board {...base} onHint={undefined} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
