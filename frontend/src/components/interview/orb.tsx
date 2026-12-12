"use client";

import { useEffect, useRef } from "react";

export type OrbMode = "idle" | "listening" | "speaking" | "thinking";

/** Degrees per second the gradients turn in each mode. */
const SPEED: Record<OrbMode, number> = { idle: 18, listening: 30, speaking: 60, thinking: 90 };

function level(mode: OrbMode, t: number): number {
  if (mode === "speaking") return 0.3 + 0.4 * Math.abs(Math.sin(t * 5.1) * Math.sin(t * 2.3 + 1));
  if (mode === "listening") return 0.15 + 0.12 * Math.abs(Math.sin(t * 3.7));
  if (mode === "thinking") return 0.2 + 0.1 * Math.sin(t * 4);
  return 0;
}

/**
 * The Siri-style interviewer orb (after smoothui.dev's siri-orb). The CSS draws
 * it; this loop turns the gradients and swells it while someone is talking.
 */
export function Orb({ mode, onLevel }: { mode: OrbMode; onLevel?: (level: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const modeRef = useRef(mode);
  const levelRef = useRef(onLevel);
  useEffect(() => {
    modeRef.current = mode;
    levelRef.current = onLevel;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let last = 0;
    let angle = 0;
    let amp = 0;
    const draw = (ts: number) => {
      const dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
      last = ts;
      const m = modeRef.current;
      amp += (level(m, ts / 1000) - amp) * 0.18;
      angle = (angle + dt * SPEED[m]) % 360;
      el.style.setProperty("--siri-angle", `${angle.toFixed(2)}deg`);
      el.style.setProperty("--amp", amp.toFixed(3));
      levelRef.current?.(m === "listening" ? amp : 0);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="siri siri--call" ref={ref} data-state={mode} aria-hidden="true">
      <div className="siri__bloom" />
      <div className="siri__clip">
        <div className="siri__disc">
          <span className="siri__sheen" />
          <span className="siri__rim" />
        </div>
      </div>
    </div>
  );
}
