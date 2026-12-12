"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { CommandPalette } from "@/components/command-palette";
import { Icon, Logo } from "@/components/ui/icons";

export interface Account {
  name: string | null;
  email: string;
}

export const NAV_LINKS = [
  { href: "/interview", label: "Mock interview" },
  { href: "/questions", label: "Interview questions" },
  { href: "/brainteasers", label: "Brain teasers" },
];

export function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function initials(name: string | null, email: string): string {
  const source = name?.trim() || email.split("@")[0];
  return source
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

// Layout effects only run in the browser; on the server use a no-op effect.
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The sticky nav: mark, sliding pill, search (⌘K), account button and mobile menu. */
export function SiteNav({ account }: { account: Account | null }) {
  return <SiteNavView account={account} pathname={usePathname()} />;
}

/**
 * The nav itself. `pathname` is null in the prerendered shell (before the URL is
 * known), which just means no link is marked as current yet.
 */
export function SiteNavView({
  account,
  pathname,
}: {
  account: Account | null;
  pathname: string | null;
}) {
  // The menu belongs to the page it was opened on, so it closes when the page changes.
  const [menuOpenOn, setMenuOpenOn] = useState<string | null>(null);
  const here = pathname ?? "";
  const menuOpen = menuOpenOn === here;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const links = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);

  const movePill = useCallback(() => {
    const box = links.current;
    const marker = pill.current;
    if (!box || !marker) return;
    const current = box.querySelector<HTMLElement>(':scope > a[aria-current="page"]');
    if (!current || getComputedStyle(marker).display === "none") {
      marker.style.opacity = "0";
      return;
    }
    const left = current.getBoundingClientRect().left - box.getBoundingClientRect().left;
    marker.style.opacity = "1";
    marker.style.width = `${current.offsetWidth}px`;
    marker.style.transform = `translateX(${left}px)`;
  }, []);

  useIsoLayoutEffect(() => {
    movePill();
  }, [pathname, movePill]);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 4);
      const max = document.documentElement.scrollHeight - innerHeight;
      nav.current?.style.setProperty("--sd-progress", max > 0 ? (scrollY / max).toFixed(4) : "0");
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", movePill);
    document.addEventListener("keydown", onKey);
    document.fonts?.ready.then(movePill);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", movePill);
      document.removeEventListener("keydown", onKey);
    };
  }, [movePill]);

  return (
    <header className={`nav${scrolled ? " is-scrolled" : ""}`} id="nav" ref={nav}>
      <div className="container nav__inner">
        <Link className="brand" href="/" aria-label="Superday home">
          <Logo />
          <span className="brand__lockup">
            <span className="brand__text">Superday</span>
          </span>
        </Link>

        <nav className={`nav__links${menuOpen ? " is-open" : ""}`} id="navLinks" aria-label="Primary" ref={links}>
          <span className="nav__pill" aria-hidden="true" ref={pill} />
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={pathname && isCurrent(pathname, link.href) ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
          <Link
            href="/contribute"
            className="nav__menu-only"
            aria-current={pathname && isCurrent(pathname, "/contribute") ? "page" : undefined}
          >
            Add a question
          </Link>
        </nav>

        <div className="nav__actions">
          <button
            className="search-trigger"
            type="button"
            aria-label="Search (Ctrl K)"
            title="Search (Ctrl K)"
            onClick={() => setPaletteOpen(true)}
          >
            <Icon name="search" />
            <span>Search</span>
            <kbd>⌘K</kbd>
          </button>
          {account ? (
            <Link
              className="icon-btn nav__account is-signed-in"
              href="/account"
              aria-label="Your prep"
              title={`${account.name ?? account.email} · Your prep`}
            >
              <span className="avatar">{initials(account.name, account.email)}</span>
            </Link>
          ) : (
            <Link className="icon-btn nav__account" href="/sign-in" aria-label="Sign in" title="Sign in">
              <Icon name="user" />
            </Link>
          )}
          <button
            className="icon-btn nav__menu"
            type="button"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            aria-expanded={menuOpen}
            aria-controls="navLinks"
            onClick={() => setMenuOpenOn(menuOpen ? null : here)}
          >
            <Icon name="menu" className="i--open" />
            <Icon name="x" className="i--close" />
          </button>
        </div>
      </div>
      {paletteOpen && <CommandPalette signedIn={account !== null} onClose={() => setPaletteOpen(false)} />}
    </header>
  );
}
