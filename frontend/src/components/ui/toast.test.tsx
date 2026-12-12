import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./toast";

function Trigger({ message, kind }: { message: string; kind?: "success" | "error" | "info" }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast(message, kind)}>
      go
    </button>
  );
}

describe("toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("announces a message and hides it after a few seconds", () => {
    const { container } = render(
      <ToastProvider>
        <Trigger message="Marked as solved" kind="success" />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "go" }).click());
    act(() => vi.advanceTimersByTime(20));

    const toast = container.querySelector(".toast") as HTMLElement;
    expect(screen.getByRole("status")).toHaveTextContent("Marked as solved");
    expect(toast).toHaveClass("toast--success", "is-on");

    act(() => vi.advanceTimersByTime(3300));
    expect(toast).not.toHaveClass("is-on");
  });

  it("uses an alert for errors", () => {
    render(
      <ToastProvider>
        <Trigger message="Could not save" kind="error" />
      </ToastProvider>,
    );
    act(() => screen.getByRole("button", { name: "go" }).click());
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
  });
});
