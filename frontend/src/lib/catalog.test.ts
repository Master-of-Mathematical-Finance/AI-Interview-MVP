import { describe, expect, it, vi } from "vitest";

import {
  NO_FILTERS,
  type Question,
  fetchTrackQuestions,
  fetchTracks,
  filterQuestions,
  topicsIn,
} from "./catalog";

const q = (id: string, topic: string, difficulty: number): Question => ({
  id,
  topic,
  difficulty,
  prompt: `Question ${id}`,
});

const questions = [
  q("a", "risk", 2),
  q("b", "probability", 3),
  q("c", "probability", 2),
  q("d", "derivatives", 1),
];

describe("filterQuestions", () => {
  it("returns every question, easiest first, with no filters", () => {
    expect(filterQuestions(questions, NO_FILTERS).map((x) => x.id)).toEqual(["d", "c", "a", "b"]);
  });

  it("filters by topic", () => {
    expect(filterQuestions(questions, { topic: "probability", difficulty: 0 }).map((x) => x.id)).toEqual([
      "c",
      "b",
    ]);
  });

  it("filters by difficulty", () => {
    expect(filterQuestions(questions, { topic: "", difficulty: 2 }).map((x) => x.id)).toEqual(["c", "a"]);
  });

  it("combines both filters", () => {
    expect(filterQuestions(questions, { topic: "probability", difficulty: 3 }).map((x) => x.id)).toEqual([
      "b",
    ]);
    expect(filterQuestions(questions, { topic: "risk", difficulty: 5 })).toEqual([]);
  });
});

describe("topicsIn", () => {
  it("lists distinct topics in the fixed topic order, unknown ones last", () => {
    expect(topicsIn([...questions, q("e", "market-making", 1)])).toEqual([
      "probability",
      "derivatives",
      "risk",
      "market-making",
    ]);
  });
});

describe("catalog requests", () => {
  it("calls the tracks and questions endpoints", async () => {
    const api = vi.fn().mockResolvedValue([]);
    await fetchTracks(api);
    await fetchTrackQuestions(api, "quant research");
    expect(api).toHaveBeenNthCalledWith(1, "/api/v1/tracks");
    expect(api).toHaveBeenNthCalledWith(2, "/api/v1/questions?track=quant%20research");
  });
});
