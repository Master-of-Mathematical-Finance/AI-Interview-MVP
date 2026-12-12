"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Page-wide motion from the prototype (ui.js / magic.js): the page-enter fade,
 * scroll reveal for sections, the cursor spotlight on cards and the button ripple.
 * Everything respects prefers-reduced-motion.
 */
export function PageEffects() {
  const pathname = usePathname();

  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const onMove = (event: PointerEvent) => {
      const card = (event.target as Element | null)?.closest?.<HTMLElement>(".bento-card, .qcard");
      if (!card) return;
      card.classList.add("mu-spot");
      const rect = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
      card.style.setProperty("--my", `${event.clientY - rect.top}px`);
    };
    const onDown = (event: PointerEvent) => {
      const button = (event.target as Element | null)?.closest?.<HTMLElement>(".btn:not(.mu-rainbow)");
      if (!button || reduced) return;
      const rect = button.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 2;
      const ripple = document.createElement("span");
      ripple.className = "mu-ripple";
      Object.assign(ripple.style, {
        width: `${size}px`,
        height: `${size}px`,
        left: `${event.clientX - rect.left - size / 2}px`,
        top: `${event.clientY - rect.top - size / 2}px`,
      });
      button.appendChild(ripple);
      ripple.addEventListener("animationend", () => ripple.remove());
    };
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);

  useEffect(() => {
    window.scrollTo?.(0, 0);
    const view = document.querySelector<HTMLElement>(".view");
    if (!view) return;
    view.classList.remove("is-entering");
    void view.offsetWidth; // restart the animation
    view.classList.add("is-entering");
    const done = setTimeout(() => view.classList.remove("is-entering"), 700);

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduced || !("IntersectionObserver" in window)) return () => clearTimeout(done);
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          observer.unobserve(entry.target);
        }),
      { rootMargin: "0px 0px -8% 0px" },
    );
    view
      .querySelectorAll<HTMLElement>(":scope > .container > .section, :scope > .container.section")
      .forEach((el, i) => {
        if (el.getBoundingClientRect().top < innerHeight * 0.9) return;
        el.classList.add("sd-reveal");
        el.style.transitionDelay = `${Math.min(i, 3) * 40}ms`;
        observer.observe(el);
      });
    return () => {
      clearTimeout(done);
      observer.disconnect();
    };
  }, [pathname]);

  return null;
}
