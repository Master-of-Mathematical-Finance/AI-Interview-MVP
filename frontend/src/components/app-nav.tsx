"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/practice", label: "Practice" },
  { href: "/progress", label: "Progress" },
];

/** The links, with `current` marked. Also the Suspense fallback (no current page known yet). */
export function AppNavLinks({ current }: { current: string | null }) {
  return (
    <nav aria-label="Main" className="app-nav">
      {LINKS.map((link) => (
        <Link
          key={link.href}
          href={link.href}
          className="app-nav__link"
          aria-current={current === link.href ? "page" : undefined}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

export function AppNav() {
  return <AppNavLinks current={usePathname()} />;
}
