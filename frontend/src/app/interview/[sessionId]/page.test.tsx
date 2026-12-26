import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import InterviewSessionPage from "./page";

// The page is a Server Component: a browser-only module anywhere in what it
// imports, other than through a Client Component, fails the build.
vi.mock("./interview-call", () => ({
  InterviewCall: ({ sessionId, voice, interviewer, pointsFrom }: Record<string, string | undefined>) => (
    <p>
      {sessionId} with {voice}
      {interviewer ? `, ${interviewer}` : ""}
      {pointsFrom ? `, points from ${pointsFrom}` : ""}
    </p>
  ),
}));
vi.mock("@/lib/openai-key", () => {
  throw new Error("the page loaded a browser-only module");
});

it.each([
  ["cedar", "cedar"],
  ["nobody", "marin"],
  [undefined, "marin"],
  [["cedar", "ash"], "marin"],
])("loads without browser-only code, and takes the voice %j as %s", async (voice, used) => {
  await act(async () => {
    render(
      <InterviewSessionPage params={Promise.resolve({ sessionId: "s1" })} searchParams={Promise.resolve({ voice })} />,
    );
  });
  expect(await screen.findByText(`s1 with ${used}`)).toBeInTheDocument();
});

it.each([
  ["mini", "s1 with cedar, mini"],
  ["standard", "s1 with cedar, standard"],
  ["gpt-4o", "s1 with cedar"],
  [undefined, "s1 with cedar"],
  [["mini", "mini"], "s1 with cedar"],
])("takes the interviewer %j, or none if the link names none we have", async (interviewer, shown) => {
  const query = Promise.resolve({ voice: "cedar", interviewer });
  await act(async () => {
    render(<InterviewSessionPage params={Promise.resolve({ sessionId: "s1" })} searchParams={query} />);
  });
  expect(await screen.findByText(shown)).toBeInTheDocument();
});

it("takes the interview whose points can be opened", async () => {
  const query = Promise.resolve({ voice: "cedar", points: "s0" });
  await act(async () => {
    render(<InterviewSessionPage params={Promise.resolve({ sessionId: "s1" })} searchParams={query} />);
  });
  expect(await screen.findByText("s1 with cedar, points from s0")).toBeInTheDocument();
});
