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

  it("keeps its indentation, and loses blank edges and a fence the interviewer added", () => {
    expect(tidyCode("\r\n    a = 1\r\n    b = 2\r\n  \r\n")).toBe("    a = 1\n    b = 2");
    // Spaces at the end of a line can be part of a string.
    const text = 's = """left  \nright"""';
    expect(tidyCode(text)).toBe(text);
    expect(tidyCode("```python\nx = 1\n```\n")).toBe("x = 1");
    expect(tidyCode(" \n ")).toBe("");
  });

  it("is refused when it is too long", () => {
    expect(tidyCode(Array(20).fill("x").join("\n"))).not.toBeNull();
    expect(tidyCode(Array(21).fill("x").join("\n"))).toBeNull();
    expect(tidyCode("x".repeat(1201))).toBeNull();
  });

  it("names its language", () => {
    expect(["Python", " SQL", "cpp", "C++"].map((l) => languageName(tidyLanguage(l)))).toEqual([
      "Python",
      "SQL",
      "C++",
      "C++",
    ]);
  });
});
