import { describe, expect, it } from "vitest";

import { INTERVIEW } from "@/test/fake-bank";

import {
  type BankFilters,
  EMPTY_FILTERS,
  activeChips,
  countBy,
  filterQuestions,
  firmsOf,
  removeChip,
} from "./bank-filter";

const marks = { solved: new Set(["q2"]), saved: new Set(["q3"]) };
const ids = (filters: Partial<BankFilters>) =>
  filterQuestions(INTERVIEW, { ...EMPTY_FILTERS, ...filters }, marks).map((q) => q.id);

describe("filterQuestions", () => {
  it("returns everything in bank order with no filters", () => {
    expect(ids({})).toEqual(["q1", "q2", "q3", "q4"]);
  });

  it("narrows by topic and firm, combining values within a filter with OR", () => {
    expect(ids({ topics: new Set(["quant"]) })).toEqual(["q2", "q4"]);
    expect(ids({ topics: new Set(["quant", "markets"]) })).toEqual(["q2", "q3", "q4"]);
    expect(ids({ firms: new Set(["RBC"]) })).toEqual(["q2", "q3"]);
    expect(ids({ topics: new Set(["quant"]), firms: new Set(["RBC"]) })).toEqual(["q2"]);
  });

  it("narrows by status", () => {
    expect(ids({ status: "solved" })).toEqual(["q2"]);
    expect(ids({ status: "todo" })).toEqual(["q1", "q3", "q4"]);
    expect(ids({ status: "saved" })).toEqual(["q3"]);
  });

  it("needs every search word somewhere in the question, firm, role, round or topic", () => {
    expect(ids({ query: "rbc option" })).toEqual(["q2"]);
    expect(ids({ query: "  SUPERDAY " })).toEqual(["q2"]);
    expect(ids({ query: "behavioural" })).toEqual(["q1"]);
    expect(ids({ query: "nothing-like-this" })).toEqual([]);
  });

  it("sorts by topic in the bank's topic order, keeping order within a topic", () => {
    expect(ids({ sort: "topic" })).toEqual(["q1", "q3", "q2", "q4"]);
  });
});

describe("filter chips", () => {
  const filters: BankFilters = {
    ...EMPTY_FILTERS,
    topics: new Set(["quant"]),
    firms: new Set(["RBC"]),
    status: "saved",
    query: " call ",
  };

  it("lists every active filter", () => {
    expect(activeChips(filters).map((c) => c.label)).toEqual(["Quant", "RBC", "Saved", "“call”"]);
    expect(activeChips(EMPTY_FILTERS)).toEqual([]);
  });

  it("removes exactly the chip's filter", () => {
    expect(removeChip(filters, "topic:quant").topics.size).toBe(0);
    expect(removeChip(filters, "firm:RBC").firms.size).toBe(0);
    expect(removeChip(filters, "status:saved").status).toBe("all");
    expect(removeChip(filters, "q:").query).toBe("");
    expect(removeChip(filters, "topic:quant").firms).toEqual(new Set(["RBC"]));
  });
});

describe("counts and firms", () => {
  it("counts questions per topic and lists firms A to Z", () => {
    expect(countBy(INTERVIEW, (q) => q.topic).get("quant")).toBe(2);
    expect(firmsOf(INTERVIEW)).toEqual(["AON", "RBC", "TD"]);
  });
});
