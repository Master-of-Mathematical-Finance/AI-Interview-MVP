"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

interface ComboboxProps {
  /** The input's id, for its `<label>`. */
  id: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  /** Accessible name for the list. */
  label: string;
  placeholder?: string;
  maxLength?: number;
  invalid?: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * A text field with `Select`'s menu under it: typing narrows the options, and a name that
 * isn't one of them can be added. The value is always what the field says, so a new name
 * is kept without choosing it. Follows the ARIA editable combobox pattern.
 */
export function Combobox({
  id,
  value,
  options,
  onChange,
  label,
  placeholder,
  maxLength,
  invalid = false,
}: ComboboxProps) {
  const menuId = useId();
  const menuRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  // Opened without typing, the menu shows every option.
  const [narrow, setNarrow] = useState(false);
  // By name, so that the highlight stays on its choice when the options load.
  const [highlighted, setHighlighted] = useState<string | null>(null);

  const name = value.trim();
  const shown = narrow ? options.filter((o) => o.toLowerCase().includes(name.toLowerCase())) : options;
  const isNew = name !== "" && !options.some((o) => same(o, name));
  const choices = isNew ? [...shown, name] : shown;
  const expanded = open && choices.length > 0;
  const active = highlighted === null ? -1 : choices.indexOf(highlighted);

  const show = (typed: boolean) => {
    setNarrow(typed);
    setHighlighted(null);
    setOpen(true);
  };
  const choose = (choice: string) => {
    onChange(choice);
    setOpen(false);
  };

  useEffect(() => {
    // Near the bottom of the screen, the menu would open out of sight.
    if (expanded) menuRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);

  useEffect(() => {
    if (expanded && active >= 0) menuRef.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [expanded, active]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // These keys are the input method's while it composes a character.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!expanded) return show(false);
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted(choices[Math.max(0, Math.min(choices.length - 1, active + step))]);
    } else if (expanded && event.key === "Enter") {
      // With nothing highlighted, Enter keeps what was typed.
      event.preventDefault();
      choose(choices[active] ?? value);
    } else if (expanded && (event.key === "Escape" || event.key === "Tab")) {
      // Closed before Tab moves on: a menu that scrolls would take the focus itself.
      if (event.key === "Escape") event.preventDefault();
      setOpen(false);
    }
  }

  const optionId = (i: number) => `${menuId}-opt-${i}`;

  return (
    <div className={`dd${expanded ? " is-open" : ""}`}>
      <input
        id={id}
        className="input dd__input"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={menuId}
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        aria-required="true"
        autoComplete="off"
        placeholder={placeholder}
        maxLength={maxLength}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          show(true);
        }}
        onClick={() => !expanded && show(false)}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      <svg className="dd__chev" viewBox="0 0 24 24" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
      <ul
        ref={menuRef}
        id={menuId}
        className="dd__menu dd__menu--field"
        role="listbox"
        aria-label={label}
        hidden={!expanded}
        // Keeps the focus, so that a click is chosen before the field's blur closes the menu.
        onMouseDown={(event) => event.preventDefault()}
      >
        {choices.map((choice, i) => (
          <li
            key={choice}
            id={optionId(i)}
            role="option"
            aria-selected={same(choice, name) && !isNew}
            className={i === active ? "is-active" : undefined}
            onMouseMove={() => i !== active && setHighlighted(choice)}
            onClick={() => choose(choice)}
          >
            <svg className="dd__tick" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span>{isNew && i === choices.length - 1 ? `Add "${choice}"` : choice}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
