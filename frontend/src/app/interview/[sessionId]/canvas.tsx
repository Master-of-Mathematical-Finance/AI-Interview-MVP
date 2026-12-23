"use client";

import { useLayoutEffect, useRef } from "react";

/** How small the writing gets, step by step (`data-fit` in superday.css); from step 2 points go in two columns. */
const SMALLEST = 3;

/**
 * The white canvas of the call. Everything on it is written as large as fits:
 * it shrinks as more goes up, and scrolls only once the smallest doesn't fit.
 */
export function Canvas({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const fit = () => {
      for (let step = 0; step <= SMALLEST; step++) {
        canvas.dataset.fit = String(step);
        if (canvas.scrollHeight <= canvas.clientHeight) return;
      }
    };
    fit();
    // Both report before the browser paints, so no wrong size is ever seen.
    const written = new MutationObserver(fit);
    written.observe(canvas, { childList: true, characterData: true, subtree: true, attributeFilter: ["hidden"] });
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit); // jsdom has none
    resized?.observe(canvas);
    return () => {
      written.disconnect();
      resized?.disconnect();
    };
  }, []);
  return (
    <div className="call__screen" ref={ref}>
      {children}
    </div>
  );
}
