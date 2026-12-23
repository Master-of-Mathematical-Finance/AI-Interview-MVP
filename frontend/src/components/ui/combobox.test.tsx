import { readFileSync } from "node:fs";

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Combobox } from "./combobox";

const FIRMS = ["AON", "RBC", "RBC Capital Markets", "TD Securities"];

interface HarnessProps {
  onSubmit?: () => void;
  invalid?: boolean;
  firms?: string[];
}

function Harness({ onSubmit = () => {}, invalid, firms = FIRMS }: HarnessProps) {
  const [value, setValue] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="firm">Firm</label>
      <Combobox id="firm" label="Firm" value={value} options={firms} onChange={setValue} invalid={invalid} />
      <button>Next</button>
    </form>
  );
}

const field = () => screen.getByRole("combobox", { name: "Firm" });
const options = () => screen.queryAllByRole("option").map((o) => o.textContent);

describe("Combobox", () => {
  it("opens every option under the field, in the other lists' style", async () => {
    render(<Harness />);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await userEvent.click(field());
    const menu = screen.getByRole("listbox", { name: "Firm" });
    expect(options()).toEqual(FIRMS);
    expect(field()).toHaveAttribute("aria-expanded", "true");
    expect(field()).toHaveAttribute("aria-controls", menu.id);
    expect(menu).toHaveClass("dd__menu", "dd__menu--field");

    const css = readFileSync("src/app/magic.css", "utf8");
    const rule = /\n\.dd__menu--field \{[^}]*\}/.exec(css)![0];
    for (const line of ["position: absolute;", "top: calc(100% + 6px);", "width: 100%;"]) expect(rule).toContain(line);
    // A long list scrolls inside the menu.
    expect(css).toMatch(/\n\.dd__menu \{[^}]*max-height: 300px;\s*overflow-y: auto;/);
  });

  it("narrows the list as you type, whatever the capitals", async () => {
    render(<Harness />);
    await userEvent.type(field(), "rbc");
    expect(options()).toEqual(["RBC", "RBC Capital Markets"]);
    await userEvent.type(field(), " cap");
    expect(options()).toEqual(["RBC Capital Markets", 'Add "rbc cap"']);
    await userEvent.click(within(screen.getByRole("listbox")).getByText("RBC Capital Markets"));
    expect(field()).toHaveValue("RBC Capital Markets");
    expect(field()).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    // Opened again, it shows the other firms too, with the chosen one marked.
    await userEvent.click(field());
    expect(options()).toEqual(FIRMS);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("RBC Capital Markets");
  });

  it("adds a name that isn't in the list", async () => {
    render(<Harness />);
    await userEvent.type(field(), "  Jane Street ");
    expect(options()).toEqual(['Add "Jane Street"']);
    await userEvent.click(screen.getByRole("option"));
    expect(field()).toHaveValue("Jane Street");
  });

  it("keeps a new name when you move to the next field", async () => {
    render(<Harness />);
    await userEvent.type(field(), "Jane Street");
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
    expect(field()).toHaveValue("Jane Street");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("closes before Tab moves on, so that a long menu can't take the focus", async () => {
    render(<Harness />);
    await userEvent.click(field());
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(field()).toHaveFocus();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("opens in view, and shrinks to what a phone's keyboard leaves, with the field still in view", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const visible = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 });
    vi.stubGlobal("visualViewport", visible);
    render(<Harness />);
    const menu = screen.getByRole("listbox", { hidden: true });
    const height = vi.spyOn(menu, "offsetHeight", "get").mockReturnValue(300);
    vi.spyOn(menu, "getBoundingClientRect").mockReturnValue({ top: 130 } as DOMRect);

    await userEvent.click(field());
    expect(scrolled.mock.contexts).toEqual([menu, field()]);
    expect(menu.style.maxHeight).toBe("");

    visible.height = 270;
    visible.dispatchEvent(new Event("resize"));
    expect(scrolled.mock.contexts.at(-1)).toBe(field());
    expect(menu.style.maxHeight).toBe("132px");

    // One choice fits; clearing the field brings the long list back, on the same small screen.
    height.mockReturnValue(50);
    await userEvent.type(field(), "x");
    expect(menu.style.maxHeight).toBe("");
    height.mockReturnValue(300);
    await userEvent.clear(field());
    expect(menu.style.maxHeight).toBe("132px");
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  });

  it("marks one option as chosen, though two differ only in their capitals", async () => {
    render(<Harness firms={["AON", "Aon"]} />);
    await userEvent.type(field(), "aon");
    expect(screen.getAllByRole("option", { selected: true })).toHaveLength(1);
    await userEvent.clear(field());
    await userEvent.type(field(), "Aon");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Aon");
  });

  it("works from the keyboard", async () => {
    const onSubmit = vi.fn();
    render(<Harness onSubmit={onSubmit} />);
    await userEvent.tab();
    await userEvent.keyboard("{ArrowDown}");
    expect(options()).toEqual(FIRMS);
    expect(field()).not.toHaveAttribute("aria-activedescendant");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(field()).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "RBC" }).id);
    await userEvent.keyboard("{Enter}");
    expect(field()).toHaveValue("RBC");

    // Escape closes the list and keeps the text.
    await userEvent.keyboard("{ArrowDown}{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(field()).toHaveValue("RBC");

    // Enter with nothing highlighted keeps what was typed, and doesn't send the form.
    await userEvent.clear(field());
    await userEvent.type(field(), "TD{Enter}");
    expect(field()).toHaveValue("TD");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the highlight on its choice when the firms load", async () => {
    const { rerender } = render(<Harness firms={[]} />);
    await userEvent.type(field(), "td{ArrowDown}");
    rerender(<Harness />);
    expect(options()).toEqual(["TD Securities", 'Add "td"']);
    expect(field()).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: 'Add "td"' }).id);
    await userEvent.keyboard("{Enter}");
    expect(field()).toHaveValue("td");
  });

  it("leaves an input method its keys while it composes", async () => {
    render(<Harness />);
    await userEvent.type(field(), "rbc");
    for (const key of ["ArrowDown", "Enter"]) {
      // Not cancelled, so the input method gets it.
      expect(fireEvent.keyDown(field(), { key, isComposing: true })).toBe(true);
    }
    // Safari's Enter that ends the composing.
    expect(fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 })).toBe(true);
    expect(field()).toHaveAttribute("aria-expanded", "true");
    expect(field()).not.toHaveAttribute("aria-activedescendant");
    expect(field()).toHaveValue("rbc");
  });

  it("says when it is required and missing", () => {
    render(<Harness invalid />);
    expect(field()).toHaveAttribute("aria-required", "true");
    expect(field()).toHaveAttribute("aria-invalid", "true");
  });
});
