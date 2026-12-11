import { describe, expect, it } from "vitest";

import { type ProgressPoint, formatScore, topicTrends } from "./results";

const point = (id: string, date: string, topics: Record<string, number>): ProgressPoint => ({
  session_id: id,
  track_name: "Trading",
  started_at: date,
  overall_score: 5,
  topic_scores: topics,
});

describe("formatScore", () => {
  it("shows one decimal", () => {
    expect(formatScore(7)).toBe("7.0");
    expect(formatScore(8.25)).toBe("8.3");
  });
});

describe("topicTrends", () => {
  it("groups scores by topic in topic order, oldest first", () => {
    const trends = topicTrends([
      point("s2", "2026-12-10T10:00:00Z", { risk: 6, probability: 8 }),
      point("s1", "2026-12-01T10:00:00Z", { probability: 5, "market-making": 4 }),
    ]);
    expect(trends.map((t) => t.topic)).toEqual(["probability", "risk", "market-making"]);
    expect(trends[0].points.map((p) => [p.sessionId, p.score])).toEqual([
      ["s1", 5],
      ["s2", 8],
    ]);
  });

  it("is empty without scored sessions", () => {
    expect(topicTrends([])).toEqual([]);
  });
});
