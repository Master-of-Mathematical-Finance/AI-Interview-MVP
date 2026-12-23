import { describe, expect, it } from "vitest";

import { languageName, splitCode, tidyCode, tidyLanguage, withCode } from "./board-code";

describe("code on the board", () => {
  it("comes back from a saved point as it went in", () => {
    for (const source of [
      "def f(x):\n    if x:\n\n        return 1\n\treturn 2",
      "SELECT '$5' AS a, '<b>' AS b -- $x$",
      'doc = """\n```\nfenced\n```\n"""',
    ])
      expect(splitCode(withCode("What does it do?", { language: "python", source }))).toEqual({
        text: "What does it do?",
        code: { language: "python", source },
      });
  });

  it("is not found in a point without any", () => {
    expect(splitCode("Think of `dict` and ```sets```")).toEqual({ text: "Think of `dict` and ```sets```" });
  });

  it("goes up exactly as written", () => {
    for (const source of [
      "\n    a = 1\n    b = 2\n\n",
      's = """left  \nright"""', // spaces that are part of a string
      "```python\nprint(1)\n```", // an example of Markdown
      "SELECT 'a\rb',\r\n  1", // a carriage return in a string
    ]) {
      expect(tidyCode(source)).toBe(source);
      expect(splitCode(withCode("Look", { language: "markdown", source })).code?.source).toBe(source);
    }
    expect(tidyCode(" \n ")).toBe("");
  });

  it("is refused when it is too long", () => {
    expect(tidyCode(Array(20).fill("x").join("\n"))).not.toBeNull();
    expect(tidyCode(Array(21).fill("x").join("\n"))).toBeNull();
    expect(tidyCode(Array(21).fill("x").join("\r\n"))).toBeNull();
    expect(tidyCode("x".repeat(1201))).toBeNull();
  });

  it("names its language", () => {
    const shown = (l: string) => languageName(tidyLanguage(l));
    expect(["Python", " SQL", "cpp", "C++", "C♯", "C#", "Constructor"].map(shown)).toEqual([
      "Python",
      "SQL",
      "C++",
      "C++",
      "C#",
      "C#",
      "Constructor",
    ]);
    expect(["", " ? ", "```", "a\nb", "x".repeat(31)].map(tidyLanguage)).toEqual(["", "", "", "", ""]);
  });
});
