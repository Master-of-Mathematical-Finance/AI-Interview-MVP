import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InterviewApi } from "@/lib/interview/api";
import { fakeInterviewApi } from "@/test/fake-interview";

import { ANNOUNCE_AFTER_MS, HINT_AFTER_MS, Hint, useHints } from "./hint";

function Question({ api, id, call = 1, ...props }: { api: InterviewApi; id: string; call?: number } & Partial<Props>) {
  const hints = useHints(api, "s1");
  return (
    <Hint key={`${call} ${id}`} hints={hints} questionId={id} speaking={false} answer="" disabled={false} {...props} />
  );
}
type Props = Parameters<typeof Hint>[0];

const button = () => screen.queryByRole("button");
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = () => act(async () => void fireEvent.click(button()!));
const TEXT = /Hint for q1: start with/;

describe("Hint", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("shows nothing at first, then a button after 30 seconds, and loads nothing until it is pressed", async () => {
    const api = fakeInterviewApi();
    render(<Question api={api} id="q1" />);
    await wait(29_999);
    expect(button()).not.toBeInTheDocument();
    await wait(1);
    expect(HINT_AFTER_MS).toBe(30_000);
    expect(button()).toHaveAccessibleName("Show hint");
    expect(button()).toHaveAttribute("aria-expanded", "false");
    expect(api.hint).not.toHaveBeenCalled();
  });

  it("speaking and typing start the 30 seconds again", async () => {
    const api = fakeInterviewApi();
    const { rerender } = render(<Question api={api} id="q1" />);
    await wait(20_000);
    rerender(<Question api={api} id="q1" speaking />);
    await wait(60_000); // a long answer
    expect(button()).not.toBeInTheDocument();
    rerender(<Question api={api} id="q1" />);
    await wait(20_000);
    rerender(<Question api={api} id="q1" answer="I" />);
    await wait(29_999);
    expect(button()).not.toBeInTheDocument();
    await wait(1);
    expect(button()).toBeInTheDocument();
  });

  it("doesn't count the time the question can't be answered (connecting, saving)", async () => {
    render(<Question api={fakeInterviewApi()} id="q1" disabled />);
    await wait(60_000);
    expect(button()).not.toBeInTheDocument();
  });

  it("shows the hint once pressed, and hides it again, loading it once", async () => {
    const api = fakeInterviewApi();
    render(<Question api={api} id="q1" />);
    await wait(HINT_AFTER_MS);
    await press();
    expect(api.hint).toHaveBeenCalledWith("s1", "q1");
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    expect(document.querySelector(".katex")).toBeInTheDocument(); // its maths is set
    expect(button()).toHaveAccessibleName("Hide hint");
    await press();
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    await press();
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    expect(api.hint).toHaveBeenCalledTimes(1);
  });

  it("starts over on another question, and keeps an opened hint for coming back", async () => {
    const api = fakeInterviewApi();
    const { rerender } = render(<Question api={api} id="q1" />);
    await wait(HINT_AFTER_MS);
    await press();
    rerender(<Question api={api} id="q2" />);
    expect(button()).not.toBeInTheDocument();
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
    await wait(HINT_AFTER_MS);
    expect(button()).toHaveAccessibleName("Show hint"); // left unopened
    rerender(<Question api={api} id="q1" />);
    const live = document.querySelector("[aria-live=polite]")!;
    expect(live).toBeEmptyDOMElement(); // there first, so that the hint coming back is announced
    await wait(ANNOUNCE_AFTER_MS);
    expect(document.querySelector("[aria-live=polite]")).toBe(live);
    expect(live).toHaveTextContent(TEXT);
    rerender(<Question api={api} id="q2" />);
    expect(button()).not.toBeInTheDocument();
  });

  it("a hint that can't be loaded offers a retry", async () => {
    const api = fakeInterviewApi();
    vi.mocked(api.hint).mockRejectedValueOnce(new Error("offline"));
    render(<Question api={api} id="q1" />);
    await wait(HINT_AFTER_MS);
    await press();
    expect(screen.getByText(/Couldn't load the hint/)).toBeInTheDocument();
    expect(button()).toHaveAccessibleName("Try again");
    await press();
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
  });

  it("a hint still loading when the call reconnects isn't asked for twice, and stays hidden once hidden", async () => {
    const api = fakeInterviewApi();
    const answers: ((text: string) => void)[] = [];
    vi.mocked(api.hint).mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const { rerender } = render(<Question api={api} id="q1" />);
    await wait(HINT_AFTER_MS);
    await press();
    rerender(<Question api={api} id="q1" call={2} />);
    await wait(ANNOUNCE_AFTER_MS);
    expect(button()).toHaveAccessibleName("Loading the hint…");
    await press();
    expect(api.hint).toHaveBeenCalledTimes(1);
    await act(async () => answers.at(-1)!("Try small cases."));
    expect(screen.getByText("Try small cases.")).toBeInTheDocument();
    await press();
    await act(async () => answers[0]("Try small cases."));
    expect(screen.queryByText("Try small cases.")).not.toBeInTheDocument();
  });

  it.each(["after", "before"])(
    "a hint that fails %s the call reconnected still says so and offers a retry",
    async (when) => {
      const api = fakeInterviewApi();
      let fail!: () => void;
      vi.mocked(api.hint).mockReturnValueOnce(new Promise((_, reject) => (fail = () => reject(new Error("offline")))));
      const { rerender } = render(<Question api={api} id="q1" />);
      await wait(HINT_AFTER_MS);
      await press();
      if (when === "before") await act(async () => fail());
      rerender(<Question api={api} id="q1" call={2} />);
      const live = document.querySelector("[aria-live=polite]")!;
      expect(live).toBeEmptyDOMElement();
      if (when === "after") await act(async () => fail());
      await wait(ANNOUNCE_AFTER_MS);
      expect(live).toHaveTextContent(/Couldn't load the hint/);
      expect(button()).toHaveAccessibleName("Try again");
      await press();
      expect(screen.getByText(TEXT)).toBeInTheDocument();
    },
  );

  it("works with the keyboard, which keeps its place, and is announced", async () => {
    const api = fakeInterviewApi();
    let answer!: (text: string) => void;
    vi.mocked(api.hint).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    render(<Question api={api} id="q1" />);
    const live = document.querySelector("[aria-live=polite]")!;
    await wait(HINT_AFTER_MS);
    expect(document.querySelector("[aria-live=polite]")).toBe(live); // there before the button is: so it is announced
    expect(live).toContainElement(button());
    vi.useRealTimers();
    await userEvent.tab();
    expect(button()).toHaveFocus();
    await userEvent.keyboard("{Enter}{Enter}"); // the second while it loads
    expect(button()).toHaveFocus();
    expect(button()).toHaveAccessibleName("Loading the hint…");
    await act(async () => answer("Try small cases."));
    expect(api.hint).toHaveBeenCalledTimes(1);
    expect(button()).toHaveFocus();
    expect(live).toHaveTextContent("Try small cases.");
    expect(button()).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(button()!.getAttribute("aria-controls")!)).toHaveTextContent("Try small cases.");
  });
});
