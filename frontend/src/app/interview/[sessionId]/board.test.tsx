import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BoardPoint } from "@/lib/interview/voice-agent";

import { Board, writeTiming } from "./board";

const point = (text: string, kind: BoardPoint["kind"] = "point"): BoardPoint => ({ key: text, kind, text });
const base = { points: [] as BoardPoint[], behavioral: false, said: "" };
/** Past the moment a new point waits to be written. */
const written = () => act(() => vi.advanceTimersByTime(writeTiming.unspokenMs));

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the board", () => {
  it("shows a behavioural point's code under its part, also when it has no other text", () => {
    const code = { language: "sql", source: "SELECT 1" };
    const points = [
      { ...point("Action: the query"), code },
      { ...point("Result:", "hint"), code },
    ];
    render(<Board {...base} behavioral points={points} />);
    expect(screen.getAllByRole("group").map((g) => g.textContent)).toEqual(["SELECT 1", "SELECT 1"]);
    expect(screen.getByText("The query")).toBeInTheDocument();
  });

  it("puts a point that starts with backticks under its part", () => {
    render(<Board {...base} behavioral points={[point("Action: ```dict``` tracked the counts")]} />);
    expect(screen.getByRole("heading", { name: /^Action/ }).parentElement).toHaveTextContent("```dict``` tracked");
  });

  it("writes a new point a second into the interviewer's speech, and those already there at once", () => {
    const { rerender } = render(<Board {...base} points={[point("One")]} />);
    expect(screen.getByText("One")).toBeInTheDocument();
    const two = [point("One"), point("Two")];
    rerender(<Board {...base} points={two} />); // the point is sent, nothing said yet
    act(() => vi.advanceTimersByTime(900));
    rerender(<Board {...base} points={two} speaking />);
    act(() => vi.advanceTimersByTime(999));
    expect(screen.queryByText("Two")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("Two")).toBeInTheDocument();
  });

  it("writes a point all the same when no speech comes with it", () => {
    const { rerender } = render(<Board {...base} />);
    rerender(<Board {...base} points={[point("One")]} />);
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.queryByText("One")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("One")).toBeInTheDocument();
  });

  it("keeps a point's moment when its speech is short, or another point comes during it", () => {
    const { rerender } = render(<Board {...base} />);
    rerender(<Board {...base} points={[point("One")]} speaking />);
    act(() => vi.advanceTimersByTime(700));
    rerender(<Board {...base} points={[point("One"), point("Two")]} speaking />);
    act(() => vi.advanceTimersByTime(100));
    rerender(<Board {...base} points={[point("One"), point("Two")]} />); // it has said both
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByText("One")).toBeInTheDocument();
    expect(screen.queryByText("Two")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(700));
    expect(screen.getByText("Two")).toBeInTheDocument();
  });

  it("writes a point a second into speech that comes late, and a pause doesn't put it off", () => {
    const { rerender } = render(<Board {...base} />);
    const one = [point("One")];
    rerender(<Board {...base} points={one} />);
    act(() => vi.advanceTimersByTime(3800));
    rerender(<Board {...base} points={one} speaking />);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.queryByText("One")).not.toBeInTheDocument();
    rerender(<Board {...base} points={one} />);
    act(() => vi.advanceTimersByTime(400));
    rerender(<Board {...base} points={one} speaking />);
    act(() => vi.advanceTimersByTime(99));
    expect(screen.queryByText("One")).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("One")).toBeInTheDocument();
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
    written();
    expect(screen.getByRole("status")).toHaveTextContent(/^Key point 2 is on the board\.$/);
    // A changed text each time: the same one again isn't read out.
    rerender(<Board {...base} points={[point("One"), point("Two"), point("Three", "hint")]} />);
    written();
    expect(screen.getByRole("status")).toHaveTextContent(/^Hint 1 is/);
    rerender(<Board {...base} points={[point("One"), point("Two"), point("Three", "hint"), point("Four", "hint")]} />);
    written();
    expect(screen.getByRole("status")).toHaveTextContent(/^Hint 2 is/);
  });

  it("brings a new point into view, without gliding when motion is reduced", () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      const { rerender } = render(<Board {...base} points={[point("One")]} />);
      expect(scrolled).not.toHaveBeenCalled();
      rerender(<Board {...base} points={[point("One"), point("Two")]} />);
      written();
      expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest", behavior: "smooth" });
      expect(scrolled.mock.contexts.at(-1)).toHaveTextContent(/Two/);
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      rerender(<Board {...base} points={[point("One"), point("Two"), point("Three")]} />);
      written();
      expect(scrolled).toHaveBeenLastCalledWith({ block: "nearest", behavior: "auto" });
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });
});
