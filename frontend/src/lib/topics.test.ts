import { describe, expect, it } from "vitest";

import { TOPIC_ORDER, topicStyle } from "./topics";

describe("topicStyle", () => {
  it("gives every known topic its own colour", () => {
    const vars = TOPIC_ORDER.map((topic) => topicStyle(topic).colorVar);
    expect(new Set(vars).size).toBe(TOPIC_ORDER.length);
  });

  it("falls back to a neutral colour and a readable label", () => {
    expect(topicStyle("fixed-income")).toEqual({ label: "Fixed income", colorVar: "--topic-other" });
  });
});
