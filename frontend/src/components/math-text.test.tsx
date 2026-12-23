import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { splitMath } from "@/lib/math";

import { MathText } from "./math-text";

describe("splitMath", () => {
  it("separates inline maths from text", () => {
    expect(splitMath("Find $E[X]$ when $X \\sim N(0,1)$.")).toEqual([
      { kind: "text", value: "Find " },
      { kind: "math", value: "E[X]" },
      { kind: "text", value: " when " },
      { kind: "math", value: "X \\sim N(0,1)" },
      { kind: "text", value: "." },
    ]);
  });

  it("keeps escaped dollar signs as text", () => {
    expect(splitMath("It costs \\$5.")).toEqual([{ kind: "text", value: "It costs $5." }]);
  });

  it("takes the other ways models write maths, displayed or inline", () => {
    expect(splitMath("So $$E = 6$$ and \\[x^2\\] but \\(y\\).")).toEqual([
      { kind: "text", value: "So " },
      { kind: "math", value: "E = 6", display: true },
      { kind: "text", value: " and " },
      { kind: "math", value: "x^2", display: true },
      { kind: "text", value: " but " },
      { kind: "math", value: "y" },
      { kind: "text", value: "." },
    ]);
    // Inside dollars, brackets are the maths' own.
    expect(splitMath("$a \\\\[2pt] b$")).toEqual([{ kind: "math", value: "a \\\\[2pt] b" }]);
  });

  it("takes an escaped dollar inside maths, and a price before displayed maths", () => {
    expect(splitMath("$$\\text{Cost \\$5}$$ or $\\$5x$")).toEqual([
      { kind: "math", value: "\\text{Cost \\$5}", display: true },
      { kind: "text", value: " or " },
      { kind: "math", value: "\\$5x" },
    ]);
    expect(splitMath("Pay $5. Then $$x^2$$.")).toEqual([
      { kind: "text", value: "Pay $5. Then " },
      { kind: "math", value: "x^2", display: true },
      { kind: "text", value: "." },
    ]);
  });

  it("leaves a lone dollar sign alone", () => {
    expect(splitMath("Pay $5 now")).toEqual([{ kind: "text", value: "Pay $5 now" }]);
  });
});

describe("dollar amounts", () => {
  // The bank's questions with more than one amount.
  it.each([
    "Suppose you construct a bear put spread by buying a put option with a strike price of $110 for a premium of $12 and selling a put option with a strike price of $100 for a premium of $5.",
    "If HH occurs, I pay you $5 and the game ends. If HT occurs, you pay me $1 and the game ends.",
    "Suppose GameStop's stock price drops from $30 to $20, but the price of its call option increases.",
    "Pay $5-$10, or ($5) or ($10).",
    "Premiums range from $.50-$.75.",
  ])("are text: %s", (text) => {
    expect(splitMath(text)).toEqual([{ kind: "text", value: text }]);
  });

  it("leave the maths beside them typeset", () => {
    expect(splitMath("Pay $5 to win $X$ or $10, where $E[X] = 7$.")).toEqual([
      { kind: "text", value: "Pay $5 to win " },
      { kind: "math", value: "X" },
      { kind: "text", value: " or $10, where " },
      { kind: "math", value: "E[X] = 7" },
      { kind: "text", value: "." },
    ]);
    expect(splitMath("A stock at $100 ($S_0 = 100$)")).toEqual([
      { kind: "text", value: "A stock at $100 (" },
      { kind: "math", value: "S_0 = 100" },
      { kind: "text", value: ")" },
    ]);
    expect(splitMath("Pay $5. Then \\[x^2\\]. Finally $y$.")).toEqual([
      { kind: "text", value: "Pay $5. Then " },
      { kind: "math", value: "x^2", display: true },
      { kind: "text", value: ". Finally " },
      { kind: "math", value: "y" },
      { kind: "text", value: "." },
    ]);
    expect(splitMath("Pay $5 [$X$].")).toEqual([
      { kind: "text", value: "Pay $5 [" },
      { kind: "math", value: "X" },
      { kind: "text", value: "]." },
    ]);
    expect(splitMath("Use $0 < x < 1 \\iff x \\in ]0,1[$ for a payoff of $5.")).toEqual([
      { kind: "text", value: "Use " },
      { kind: "math", value: "0 < x < 1 \\iff x \\in ]0,1[" },
      { kind: "text", value: " for a payoff of $5." },
    ]);
    // Maths may end in a bracket itself, or in a sign that is an exponent.
    expect(splitMath("For $X \\in [0,1[$, as $x \\to 0^+$ or $0^-$, pay $5.")).toEqual([
      { kind: "text", value: "For " },
      { kind: "math", value: "X \\in [0,1[" },
      { kind: "text", value: ", as " },
      { kind: "math", value: "x \\to 0^+" },
      { kind: "text", value: " or " },
      { kind: "math", value: "0^-" },
      { kind: "text", value: ", pay $5." },
    ]);
    expect(
      splitMath("Pay $5-$X$ or $5/$Y$.")
        .filter((s) => s.kind === "math")
        .map((s) => s.value),
    ).toEqual(["X", "Y"]);
    expect(splitMath("Up $40\\%$, as $r = i - \\pi$")).toEqual([
      { kind: "text", value: "Up " },
      { kind: "math", value: "40\\%" },
      { kind: "text", value: ", as " },
      { kind: "math", value: "r = i - \\pi" },
    ]);
  });
});

describe("MathText", () => {
  it("renders maths as MathML that screen readers can read", () => {
    const { container } = render(<MathText text="Show $d\ln S_t$ here" />);
    const math = container.querySelector("math");
    expect(math).not.toBeNull();
    expect(container.querySelector("annotation")?.textContent).toBe("d\\ln S_t");
    // The visual rendering is hidden from assistive technology.
    expect(container.querySelector(".katex-html")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).toContain("Show ");
  });

  it("puts displayed maths on a line of its own", () => {
    const { container } = render(<MathText text="So $$E = 6$$" />);
    expect(container.querySelector(".katex-display math")).not.toBeNull();
  });

  it("shows invalid maths as an error instead of throwing", () => {
    const { container } = render(<MathText text="Bad $\frac{1}{$" />);
    expect(container.querySelector(".katex-error")).not.toBeNull();
  });

  it("does not render HTML from the input", () => {
    const { container } = render(<MathText text={'<img src=x onerror="alert(1)"> $\\href{javascript:alert(1)}{x}$'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });
});
