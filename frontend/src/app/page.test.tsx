import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Home from "./page";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const SUMMARY = { interview_questions: 297, brain_teasers: 25, firms: ["AON", "Acme Capital", "RBC"] };

function mockSummary(response: Response | Error) {
  const fetchMock = vi.fn<typeof fetch>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("home page", () => {
  it("leads with the offer and links to the mock interview and the questions", async () => {
    mockSummary(Response.json(SUMMARY));
    render(await Home());

    expect(screen.getByRole("heading", { level: 1, name: "Get the quant offer." })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start a mock interview" })).toHaveAttribute("href", "/interview");
    expect(screen.getByRole("link", { name: "Browse questions" })).toHaveAttribute("href", "/questions");
    expect(screen.getByRole("link", { name: /Add a question/ })).toHaveAttribute("href", "/contribute");
  });

  it("shows the firms and counts from the catalog summary", async () => {
    const fetchMock = mockSummary(Response.json(SUMMARY));
    const { container } = render(await Home());

    expect(fetchMock).toHaveBeenCalledWith("http://api.test/api/v1/catalog/summary");
    expect(screen.getByText("Questions reported from interviews at")).toBeInTheDocument();
    const track = container.querySelector(".mu-marquee__track") as HTMLElement;
    expect(within(track).getByText("RBC")).toBeInTheDocument();
    expect(within(track).getByText("Acme Capital")).toBeInTheDocument();
    // Known firms use their logo; others fall back to a monogram.
    expect(track.querySelector('img[src="/logos/rbc.svg"]')).not.toBeNull();
    expect(within(track).getByText("A", { selector: ".mu-logo__mono" })).toBeInTheDocument();
    expect(screen.getByText("297")).toBeInTheDocument();
    expect(screen.getByText("25")).toBeInTheDocument();
  });

  it("still renders without the marquee when the API is down", async () => {
    mockSummary(new Error("offline"));
    const { container } = render(await Home());

    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(container.querySelector(".mu-marquee")).toBeNull();
  });
});
