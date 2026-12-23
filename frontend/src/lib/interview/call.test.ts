import { describe, expect, it } from "vitest";

import {
  answeredCount,
  estimateMinutes,
  formatClock,
  goToQuestion,
  introFor,
  markFillers,
  outOf100,
  plainText,
  questionStatus,
  scoreClass,
  skipQuestion,
  starCoverage,
  startCall,
  submitAnswer,
  verdict,
} from "./call";

const answer = (text: string) => ({ text });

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

  it("keeps the dollar signs of amounts, and drops only those of maths", () => {
    expect(plainText("GameStop drops from $30 to $20.")).toBe("GameStop drops from $30 to $20.");
    expect(plainText("Flips until $HH$?")).toBe("Flips until HH?");
    expect(plainText("I pay you $5 if $X = 1$, or \\$1 if not.")).toBe("I pay you $5 if X = 1, or $1 if not.");
    // An amount beside maths, and maths that starts with a number.
    expect(plainText("The fee is $30+$X$.")).toBe("The fee is $30+X.");
    for (const sign of [..."+-−–—*×·/÷±=<>≤≥≈≠(:,;~", "<=", ">=", "==", "=>", " <= ("])
      expect(plainText(`It is $30${sign}$X$, or $5${sign}$Y$.`)).toBe(`It is $30${sign}X, or $5${sign}Y.`);
    for (const [text, plain] of [
      ["The fee is $30+X$.", "The fee is 30+X."],
      ["Pay if $30<=X$, or $1 < x$.", "Pay if 30<=X, or 1 < x."],
      ["Use the $30+$ bucket, not $X$.", "Use the 30+ bucket, not X."],
      ["For a $30 trade, the range is $2σ$–$kσ$.", "For a $30 trade, the range is 2σ–kσ."],
      ["Between $2$-$X$ and $50%$/$Y$.", "Between 2-X and 50%/Y."],
      ["Either $f(2)$+$X$ or $3!$-$Y$.", "Either f(2)+X or 3!-Y."],
    ])
      expect(plainText(text)).toBe(plain);
  });

  it("formats the clock, verdict and score colour", () => {
    expect(formatClock(75.9)).toBe("1:15");
    expect(verdict(8.6)).toBe("Excellent");
    expect(verdict(6)).toBe("Solid foundation");
    expect(verdict(1)).toBe("Keep practising");
    expect([7.5, 5.5, 2].map(scoreClass)).toEqual(["good", "mid", "low"]);
  });

  it("shows scores as whole numbers out of 100, worded and coloured by the number shown", () => {
    expect([0, 4, 6.4, 6.45, 7.25, 10].map(outOf100)).toEqual([0, 40, 64, 65, 73, 100]);
    expect([8.5, 7, 5.5, 3.5].map(verdict)).toEqual(["Excellent", "Strong answer", "Solid foundation", "Needs work"]);
    expect([7, 5].map(scoreClass)).toEqual(["good", "mid"]);
    expect([verdict(6.94), scoreClass(6.94)]).toEqual(["Solid foundation", "mid"]); // reads 69
    expect([verdict(6.96), scoreClass(6.96)]).toEqual(["Strong answer", "good"]); // reads 70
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
