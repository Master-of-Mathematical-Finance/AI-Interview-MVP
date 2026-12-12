"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Magic UI "Word Rotate": cycles through `words`, and the slot glides to each word's
 * width so the headline never jumps. Static under prefers-reduced-motion.
 */
export function WordRotate({ words, interval = 2600 }: { words: string[]; interval?: number }) {
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<"" | "is-out" | "is-pre">("");
  const slot = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);

  useIsoLayoutEffect(() => {
    const fit = () => {
      if (!slot.current || !probe.current) return;
      const px = probe.current.offsetWidth;
      slot.current.style.width = px ? `${px + 2}px` : "";
    };
    fit();
    document.fonts?.ready.then(fit);
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [index]);

  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let swap: ReturnType<typeof setTimeout>;
    let settle: ReturnType<typeof setTimeout>;
    const timer = setInterval(() => {
      if (document.hidden) return;
      setPhase("is-out");
      swap = setTimeout(() => {
        setIndex((i) => (i + 1) % words.length);
        setPhase("is-pre");
        settle = setTimeout(() => setPhase(""), 30);
      }, 380);
    }, interval);
    return () => {
      clearInterval(timer);
      clearTimeout(swap);
      clearTimeout(settle);
    };
  }, [words.length, interval]);

  return (
    <span className="mu-rotate" ref={slot}>
      <span className={`mu-rotate__word ${phase}`.trim()}>{words[index]}</span>
      <span className="mu-rotate__probe" ref={probe} aria-hidden="true">
        {words[index]}
      </span>
    </span>
  );
}
