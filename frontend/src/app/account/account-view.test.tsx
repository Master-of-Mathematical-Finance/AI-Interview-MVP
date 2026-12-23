import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import type { AccountApi } from "@/lib/account-api";
import { INTERVIEW, TEASERS, question } from "@/test/fake-bank";

import { AccountView, firstName } from "./account-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({ getSupabaseBrowserClient: () => ({ auth: { signOut: vi.fn() } }) }));

const mark = (id: string, solved: boolean, saved: boolean, savedAt: string | null = null) => ({
  question_id: id,
  solved,
  saved,
  solved_at: solved ? "2026-12-01T00:00:00Z" : null,
  saved_at: savedAt,
});

function fakeAccountApi(overrides: Partial<AccountApi> = {}): AccountApi {
  return {
    profile: vi.fn(async () => ({
      id: "u1",
      email: "ada.lovelace@mail.utoronto.ca",
      display_name: "Ada Lovelace",
      cohort: "MMF ’27",
    })),
    marks: vi.fn(async () => [
      mark("q1", true, false),
      mark("q2", true, true, "2026-12-02T00:00:00Z"),
      mark("t1", false, true, "2026-12-05T00:00:00Z"),
      mark("gone", true, true, "2026-12-06T00:00:00Z"),
    ]),
    questions: vi.fn(async () => [...INTERVIEW, ...TEASERS]),
    progress: vi.fn(async () => ({
      sessions: [
        {
          session_id: "s1",
          track_name: "Quant",
          started_at: "2026-12-01T10:00:00Z",
          overall_score: 6.5,
          topic_scores: {},
          question_count: 5,
          answered_count: 4,
        },
        {
          session_id: "s2",
          track_name: "Mixed",
          started_at: "2026-12-09T10:00:00Z",
          overall_score: 8,
          topic_scores: {},
          question_count: 1,
          answered_count: 1,
        },
      ],
      topics: [],
    })),
    ...overrides,
  };
}

const renderAccount = (api = fakeAccountApi()) =>
  render(
    <ToastProvider>
      <AccountView api={api} />
    </ToastProvider>,
  );

describe("AccountView", () => {
  it("lists a saved question's amounts with their dollar signs", async () => {
    const q = question({ id: "q1", prompt: "It drops from $30 to $20. Is $X$ up?" });
    const marks = vi.fn(async () => [mark("q1", false, true, "2026-12-02T00:00:00Z")]);
    renderAccount(fakeAccountApi({ marks, questions: vi.fn(async () => [q]) }));
    expect(await screen.findByText("It drops from $30 to $20. Is X up?")).toBeInTheDocument();
  });

  it("greets the student with their cohort and email", async () => {
    renderAccount();
    expect(await screen.findByRole("heading", { name: "Hi, Ada." })).toBeInTheDocument();
    expect(screen.getByText("MMF ’27 · ada.lovelace@mail.utoronto.ca")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("counts solved questions out of the bank, saved ones and mock interviews", async () => {
    renderAccount();
    await screen.findByRole("heading", { name: "Hi, Ada." });
    const stats = [...document.querySelectorAll(".acc-stat")].map((s) => s.textContent);
    // Marks for questions no longer in the bank are ignored.
    expect(stats).toEqual(["2/6questions solved", "2saved for later", "2mock interviews"]);
  });

  it("lists saved questions newest first, linking to each", async () => {
    renderAccount();
    const saved = within(await screen.findByRole("region", { name: "Saved questions" }));
    const links = saved.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/brainteasers/t1", "/questions/q2"]);
    expect(links[0]).toHaveTextContent("The 100 lockers");
    expect(links[1]).toHaveTextContent("Price a call option.RBC");
  });

  it("lists recent mock interviews with scores, newest first", async () => {
    renderAccount();
    const recent = within(await screen.findByRole("region", { name: "Recent mock interviews" }));
    expect(recent.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "Mixed1 question · Dec 9 · 80/100",
      "Quant4 questions · Dec 1 · 65/100",
    ]);
    expect(recent.getAllByRole("link")[0]).toHaveAttribute("href", "/interview/s2");
  });

  it("shows friendly empty states", async () => {
    renderAccount(
      fakeAccountApi({ marks: vi.fn(async () => []), progress: vi.fn(async () => ({ sessions: [], topics: [] })) }),
    );
    expect(await screen.findByText(/Nothing saved yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start one" })).toHaveAttribute("href", "/interview");
  });

  it("offers a retry when loading fails", async () => {
    const profile = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ id: "u1", email: "kim@utoronto.ca", display_name: null, cohort: null });
    renderAccount(fakeAccountApi({ profile }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Hi, Kim." })).toBeInTheDocument();
  });

  it("falls back to the email for a first name", () => {
    expect(firstName({ display_name: "  ", email: "jo.smith@utoronto.ca" })).toBe("Jo");
    expect(firstName({ display_name: "Grace Hopper", email: "x@y" })).toBe("Grace");
  });
});
