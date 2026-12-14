import { describe, expect, it } from "vitest";

import {
  answeredCount,
  estimateMinutes,
  formatClock,
  goToQuestion,
  introFor,
  markFillers,
  plainText,
  questionStatus,
  scoreClass,
  skipQuestion,
  starCoverage,
  startCall,
  submitAnswer,
  verdict,
} from "./call";

const answer = (text: string) => ({ text, typed: true });

describe("the call state machine", () => {
  it("starts on the first question with nothing answered", () => {
    const s = startCall(3);
    expect(s.current).toBe(0);
    expect(answeredCount(s)).toBe(0);
    expect([0, 1, 2].map((i) => questionStatus(s, i))).toEqual(["now", "pending", "pending"]);
    expect(startCall(0).finished).toBe(true);
  });

  it("saves an answer and moves to the next unanswered question", () => {
    let s = submitAnswer(startCall(3), answer("A"));
    expect(s.current).toBe(1);
    expect(questionStatus(s, 0)).toBe("done");

    s = goToQuestion(s, 2);
    s = submitAnswer(s, answer("C"));
    expect(s.finished).toBe(true);

    // Going back to an unanswered question and answering it skips past answered ones.
    s = submitAnswer(goToQuestion(skipQuestion(startCall(3)), 0), answer("A"));
    expect(s.current).toBe(1);
  });

  it("skips without saving and marks the question skipped", () => {
    const s = skipQuestion(startCall(3));
    expect(s.current).toBe(1);
    expect(s.answers[0]).toBeUndefined();
    expect(questionStatus(s, 0)).toBe("skipped");
  });

  it("finishes when the last question is answered or skipped", () => {
    let s = startCall(2);
    s = submitAnswer(s, answer("A"));
    expect(s.finished).toBe(false);
    expect(skipQuestion(s).finished).toBe(true);
    expect(submitAnswer(s, answer("B")).finished).toBe(true);
  });

  it("replaces an earlier answer when a question is answered again", () => {
    let s = submitAnswer(startCall(2), answer("first"));
    s = submitAnswer(goToQuestion(s, 0), answer("second"));
    expect(s.answers[0]?.text).toBe("second");
    expect(answeredCount(s)).toBe(1);
  });

  it("ignores jumps out of range or to the current question", () => {
    const s = startCall(2);
    expect(goToQuestion(s, 5)).toBe(s);
    expect(goToQuestion(s, 0)).toBe(s);
  });

  it("picks the interviewer's intro by position", () => {
    expect([0, 1, 2].map((i) => introFor(i, 3))).toEqual(["first", "next", "last"]);
  });
});

describe("call helpers", () => {
  it("turns question HTML and maths into plain words", () => {
    expect(plainText("Find $E[X]$ & $\\sigma^2$.")).toBe("Find E[X] & 2.");
    // Angle brackets in a plain-text prompt are maths, not tags.
    expect(plainText("Is $a<b>c$ when a<b and c>d?")).toBe("Is a<b>c when a<b and c>d?");
  });

  it("formats the clock, verdict and score colour", () => {
    expect(formatClock(75.9)).toBe("1:15");
    expect(verdict(8.6)).toBe("Excellent");
    expect(verdict(6)).toBe("Solid foundation");
    expect(verdict(1)).toBe("Keep practising");
    expect([7.5, 5.5, 2].map(scoreClass)).toEqual(["good", "mid", "low"]);
  });

  it("estimates the interview's length", () => {
    expect(estimateMinutes(3, "quant")).toBe(8);
    expect(estimateMinutes(3, "behavioral")).toBe(7);
  });

  it("marks filler words and tracks STAR coverage", () => {
    expect(
      markFillers("So um I built it")
        .filter((p) => p.filler)
        .map((p) => p.text),
    ).toEqual(["um"]);
    expect(starCoverage("During my internship I built a model and as a result we saved time")).toEqual({
      situation: true,
      task: false,
      action: true,
      result: true,
    });
  });
});
