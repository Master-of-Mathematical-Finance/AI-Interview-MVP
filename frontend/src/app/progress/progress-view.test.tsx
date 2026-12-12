import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import type { ApiCall } from "@/lib/catalog";
import type { Progress } from "@/lib/results";

import { ProgressView } from "./progress-view";

const PROGRESS: Progress = {
  sessions: [
    {
      session_id: "s-1",
      track_name: "Trading",
      started_at: "2026-12-01T15:00:00Z",
      overall_score: 5,
      topic_scores: { probability: 5, derivatives: 6 },
    },
    {
      session_id: "s-2",
      track_name: "Quant research",
      started_at: "2026-12-10T15:00:00Z",
      overall_score: 8,
      topic_scores: { probability: 8.5 },
    },
  ],
  topics: [],
};

const api = (value: unknown) =>
  vi.fn(async () => {
    if (value instanceof Error) throw value;
    return value;
  }) as never as ApiCall;

describe("ProgressView", () => {
  it("shows a trend panel per topic with a text summary", async () => {
    render(<ProgressView api={api(PROGRESS)} />);
    const figures = await screen.findAllByRole("figure");
    expect(figures.map((f) => within(f).getByText(/Probability|Derivatives/).textContent)).toEqual([
      "Probability",
      "Derivatives",
    ]);
    expect(figures[0]).toHaveTextContent("Latest 8.5 · +3.5 since first · 2 interviews");
    expect(figures[1]).toHaveTextContent("Latest 6.0 · 1 interview");
    // The drawing is hidden from screen readers; the caption and table carry the data.
    expect(figures[0].querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("lists every interview in a table, newest first, linking to its feedback", async () => {
    render(<ProgressView api={api(PROGRESS)} />);
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Date",
      "Track",
      "Overall",
      "Probability",
      "Derivatives",
    ]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Quant research");
    expect(rows[0]).toHaveTextContent("8.0");
    expect(within(rows[0]).getByLabelText("not covered")).toBeInTheDocument();
    expect(within(rows[1]).getByRole("link")).toHaveAttribute("href", "/interview/s-1");
  });

  it("shows an empty state before any scored interview", async () => {
    render(<ProgressView api={api({ sessions: [], topics: [] })} />);
    expect(await screen.findByRole("heading", { name: "No scored interviews yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start practising" })).toHaveAttribute("href", "/interview");
  });

  it("shows loading, then an error with retry", async () => {
    const user = userEvent.setup();
    let fail = true;
    const call = vi.fn(async () => {
      if (fail) throw new ApiError(500, "x");
      return PROGRESS;
    }) as never as ApiCall;
    render(<ProgressView api={call} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your progress");
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't load your progress");
    fail = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });
});
