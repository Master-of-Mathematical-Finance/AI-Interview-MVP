import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Modal } from "./modal";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <Modal label="Question" onClose={() => setOpen(false)}>
          <p>Body</p>
        </Modal>
      )}
    </>
  );
}

describe("Modal", () => {
  it("takes focus, locks scrolling, and gives both back on Escape", async () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Question" });
    expect(dialog).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
    expect(opener).toHaveFocus();
  });

  it("closes from the close button and the backdrop", async () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal label="Question" onClose={onClose}>
        <p>Body</p>
      </Modal>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await userEvent.click(container.querySelector(".modal__backdrop") as Element);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
