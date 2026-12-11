import { describe, expect, it } from "vitest";

import { type HistoryItem, transcript, unsavedTurns } from "./turns";

const assistant = (id: string, text: string | null, status = "completed"): HistoryItem => ({
  itemId: id,
  type: "message",
  role: "assistant",
  status,
  content: [{ type: "output_audio", transcript: text }],
});
const user = (id: string, text: string | null, status = "completed"): HistoryItem => ({
  itemId: id,
  type: "message",
  role: "user",
  status,
  content: [{ type: "input_audio", transcript: text }],
});

describe("transcript", () => {
  it("maps roles to speakers and keeps order", () => {
    expect(transcript([assistant("a", "Hello."), user("b", "Hi  there")])).toEqual([
      { id: "a", speaker: "interviewer", content: "Hello.", final: true },
      { id: "b", speaker: "candidate", content: "Hi there", final: true },
    ]);
  });

  it("skips system messages, tool calls and items without words yet", () => {
    const history: HistoryItem[] = [
      { itemId: "s", type: "message", role: "system", content: [{ type: "input_text", text: "x" }] },
      { itemId: "f", type: "function_call", status: "completed" },
      user("u", null),
      assistant("e", "   "),
    ];
    expect(transcript(history)).toEqual([]);
  });

  it("marks in-progress items as not final and interrupted ones as final", () => {
    const turns = transcript([assistant("a", "So the answer", "in_progress"), assistant("b", "Let", "incomplete")]);
    expect(turns.map((t) => t.final)).toEqual([false, true]);
  });
});

describe("unsavedTurns", () => {
  const history = [assistant("a", "Question one?"), user("b", "My answer"), assistant("c", "Next", "in_progress")];

  it("returns finished turns that are not saved yet", () => {
    expect(unsavedTurns(history, new Set(["a"]))).toEqual([{ id: "b", speaker: "candidate", content: "My answer" }]);
  });

  it("waits for a candidate's transcript before saving their turn", () => {
    expect(unsavedTurns([user("b", null)], new Set())).toEqual([]);
  });

  it("keeps order: a later reply waits for an earlier pending transcript", () => {
    const pending = [assistant("a", "Q1?"), user("b", null), assistant("c", "Q2?")];
    expect(unsavedTurns(pending, new Set()).map((t) => t.id)).toEqual(["a"]);
    const done = [assistant("a", "Q1?"), user("b", "Answer"), assistant("c", "Q2?")];
    expect(unsavedTurns(done, new Set(["a"])).map((t) => t.id)).toEqual(["b", "c"]);
  });

  it("skips turns without words when the interview ends", () => {
    const history = [assistant("a", "Q1?"), user("b", null), user("c", "Late answer", "in_progress")];
    expect(unsavedTurns(history, new Set(), { includeInProgress: true }).map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("includes in-progress turns when the interview ends", () => {
    expect(unsavedTurns(history, new Set(["a", "b"]), { includeInProgress: true })).toEqual([
      { id: "c", speaker: "interviewer", content: "Next" },
    ]);
  });
});
