"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

import { DIFFICULTY_LABEL, difficultyLevel } from "@/lib/bank";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Easy / Medium / Hard, from the bank's 1–5 difficulty. */
export function DifficultyPill({ difficulty }: { difficulty: number | null }) {
  const level = difficultyLevel(difficulty);
  return level ? <span className={`pill pill--${level}`}>{DIFFICULTY_LABEL[level]}</span> : null;
}

/** The circular progress ring; `pct` is clamped to 0–100. */
export function Ring({ pct, children }: { pct: number; children: React.ReactNode }) {
  const dash = Math.max(0, Math.min(100, pct));
  return (
    <div className="ring">
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <circle cx="18" cy="18" r="15.5" className="ring-bg" pathLength={100} />
        <circle
          cx="18"
          cy="18"
          r="15.5"
          className="ring-fg"
          pathLength={100}
          strokeDasharray={`${dash} 100`}
        />
      </svg>
      <span>{children}</span>
    </div>
  );
}

const reducedMotion = () =>
  typeof window !== "undefined" &&
  (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

/**
 * Number Flow: digits that change roll out, and the new ones roll in from the
 * direction of the change; digits that stay the same don't move.
 */
export function NumberFlow({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(value);
  const next = String(value);

  useIsoLayoutEffect(() => {
    const el = ref.current;
    const prev = String(previous.current);
    previous.current = value;
    if (!el || prev === next || reducedMotion() || typeof el.animate !== "function") return;
    const up = value > Number(prev);
    const opts = { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
    const cells = [...el.querySelectorAll<HTMLElement>(".nflow__d")];
    const offset = next.length - prev.length;
    cells.forEach((cell, k) => {
      const before = prev[k - offset];
      if (offset === 0 && before === next[k]) return;
      cell.animate(
        [{ opacity: 0, transform: `translateY(${up ? 60 : -60}%)` }, { opacity: 1, transform: "none" }],
        opts,
      );
      if (before === undefined) return;
      const old = document.createElement("span");
      old.className = "nflow__old";
      old.textContent = before;
      cell.appendChild(old);
      old
        .animate(
          [{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateY(${up ? -60 : 60}%)` }],
          opts,
        )
        .finished.then(
          () => old.remove(),
          () => old.remove(),
        );
    });
  }, [value, next]);

  return (
    <span className="nflow" ref={ref} aria-label={next}>
      {[...next].map((digit, k) => (
        <span className="nflow__d" aria-hidden="true" key={`${k}-${next.length}`}>
          {digit}
        </span>
      ))}
    </span>
  );
}

function place(box: HTMLElement, row: HTMLElement) {
  box.style.transform = `translateY(${row.offsetTop}px)`;
  box.style.height = `${row.offsetHeight}px`;
}

/**
 * Fluid highlight, rendered as the first children of a list with class "fluid": one
 * soft highlight glides between rows as you hover, and a second marker slides to the
 * row matching `activeSelector`. `version` re-places the marker when the list changes.
 */
export function FluidMarks({
  rowSelector,
  activeSelector,
  version,
}: {
  rowSelector: string;
  activeSelector?: string;
  version?: unknown;
}) {
  const hover = useRef<HTMLSpanElement>(null);
  const active = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const marker = hover.current;
    const box = marker?.parentElement;
    if (!marker || !box) return;
    let on = false;
    const over = (event: PointerEvent) => {
      const row = (event.target as Element).closest<HTMLElement>(rowSelector);
      if (!row || !box.contains(row)) return;
      if (!on) {
        marker.classList.add("is-still");
        place(marker, row);
        void marker.offsetWidth;
        marker.classList.remove("is-still");
      }
      place(marker, row);
      marker.classList.add("is-on");
      on = true;
    };
    const leave = () => {
      marker.classList.remove("is-on");
      on = false;
    };
    box.addEventListener("pointerover", over);
    box.addEventListener("pointerleave", leave);
    return () => {
      box.removeEventListener("pointerover", over);
      box.removeEventListener("pointerleave", leave);
    };
  }, [rowSelector]);

  useIsoLayoutEffect(() => {
    const marker = active.current;
    const row = activeSelector
      ? marker?.parentElement?.querySelector<HTMLElement>(activeSelector)
      : null;
    if (!marker) return;
    marker.hidden = !row;
    if (!row) return;
    place(marker, row);
    const frame = requestAnimationFrame(() => marker.classList.remove("is-still"));
    return () => cancelAnimationFrame(frame);
  }, [activeSelector, version]);

  return (
    <>
      <span className="fluid__hover" aria-hidden="true" ref={hover} />
      {activeSelector ? (
        <span className="fluid__active is-still" aria-hidden="true" ref={active} />
      ) : null}
    </>
  );
}
