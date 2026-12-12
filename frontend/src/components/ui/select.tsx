"use client";

import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface SelectProps<T extends string> {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** Accessible name for the button. */
  label: string;
  /** Smaller, auto-width variant used in toolbars. */
  compact?: boolean;
  /** Form field name: a hidden input carries the value for FormData. */
  name?: string;
  className?: string;
}

/**
 * The prototype's styled dropdown: a button that opens a listbox. The browser's own
 * option list can't be styled, so this draws its own, following the ARIA
 * select-only combobox pattern.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  compact = false,
  name,
  className,
}: SelectProps<T>) {
  const id = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const selected = options[selectedIndex];

  const show = () => {
    setActive(selectedIndex);
    setOpen(true);
  };
  const close = () => setOpen(false);
  const choose = (index: number) => {
    const option = options[index];
    close();
    btnRef.current?.focus();
    if (option && option.value !== value) onChange(option.value);
  };

  // The menu is position: fixed so scrolling panels can't clip it.
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) return;
    const r = btn.getBoundingClientRect();
    menu.style.minWidth = `${r.width}px`;
    const h = Math.min(menu.scrollHeight, 300);
    const w = menu.offsetWidth;
    const below = window.innerHeight - r.bottom;
    const up = below < h + 12 && r.top > below;
    menu.style.top = up ? `${Math.max(8, r.top - h - 6)}px` : `${r.bottom + 6}px`;
    const left = compact ? r.right - w : r.left;
    menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
  }, [open, compact]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onScroll = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("click", onClick);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const keys = ["ArrowDown", "ArrowUp", "Enter", " "];
    if (!open) {
      if (keys.includes(event.key)) {
        event.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(last, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(last);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      close();
    }
  }

  const menuId = `${id}-menu`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const classes = ["dd", compact && "dd--compact", open && "is-open", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes} ref={wrapRef}>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        ref={btnRef}
        type="button"
        className="dd__btn"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={label}
        aria-activedescendant={open ? optionId(active) : undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={onKeyDown}
      >
        <span className="dd__value">{selected?.label ?? ""}</span>
        <svg className="dd__chev" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <ul
        ref={menuRef}
        id={menuId}
        className="dd__menu"
        role="listbox"
        aria-label={label}
        hidden={!open}
        onMouseDown={(event) => event.preventDefault()}
      >
        {options.map((option, i) => (
          <li
            key={option.value}
            id={optionId(i)}
            role="option"
            aria-selected={i === selectedIndex}
            className={i === active ? "is-active" : undefined}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => choose(i)}
          >
            <svg className="dd__tick" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span>{option.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
