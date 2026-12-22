import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import InterviewSessionPage from "./page";

// The page is a Server Component: a browser-only module anywhere in what it
// imports, other than through a Client Component, fails the build.
vi.mock("./interview-call", () => ({
  InterviewCall: ({ sessionId, voice }: { sessionId: string; voice: string }) => (
    <p>
      {sessionId} with {voice}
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
