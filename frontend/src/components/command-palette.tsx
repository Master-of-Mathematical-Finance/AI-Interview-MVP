"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { Icon, type IconName } from "@/components/ui/icons";
import { type BankQuestion, questionHref, questionLabel, topicName } from "@/lib/bank";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";

export interface PaletteItem {
  label: string;
  href: string;
  icon: IconName;
  meta?: string;
}

export const PAGES: PaletteItem[] = [
  { label: "Home", href: "/", icon: "grid" },
  { label: "Mock interview", href: "/interview", icon: "mic" },
  { label: "Interview questions", href: "/questions", icon: "file" },
  { label: "Brain teasers", href: "/brainteasers", icon: "bulb" },
  { label: "Add a question", href: "/contribute", icon: "plus" },
  { label: "Your prep", href: "/account", icon: "user" },
];

/** Every word of the query must appear somewhere in the text. */
export function matches(query: string, text: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = text.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export function searchText(q: BankQuestion): string {
  return [questionLabel(q), q.firm, q.role, q.round, topicName(q.topic)].filter(Boolean).join(" ");
}

export function paletteGroups(query: string, questions: BankQuestion[]): [string, PaletteItem[]][] {
  const pages = PAGES.filter((p) => matches(query, p.label));
  const found = questions
    .filter((q) => matches(query, searchText(q)))
    .slice(0, 8)
    .map<PaletteItem>((q) => ({
      label: questionLabel(q),
      href: questionHref(q),
      icon: q.source === "brainteaser" ? "bulb" : "file",
      meta: topicName(q.topic),
    }));
  const groups: [string, PaletteItem[]][] = [
    ["Pages", pages],
    ["Questions", found],
  ];
  return groups.filter(([, items]) => items.length > 0);
}

type LoadQuestions = () => Promise<BankQuestion[]>;

const loadBank: LoadQuestions = () =>
  authedApiFetch<BankQuestion[]>("/api/v1/questions?source=interview&source=brainteaser");

interface CommandPaletteProps {
  onClose: () => void;
  /** Questions are searchable only when signed in (the bank is for UofT students). */
  signedIn: boolean;
  loadQuestions?: LoadQuestions;
}

/** ⌘K search over pages and, when signed in, the question bank. */
export function CommandPalette({ onClose, signedIn, loadQuestions = loadBank }: CommandPaletteProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [questions, setQuestions] = useState<BankQuestion[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    input.current?.focus();
    if (!signedIn) return;
    let cancelled = false;
    loadQuestions().then(
      (data) => !cancelled && setQuestions(data),
      () => {}, // Pages still work without the bank.
    );
    return () => {
      cancelled = true;
    };
  }, [signedIn, loadQuestions]);

  const groups = useMemo(() => paletteGroups(query, questions), [query, questions]);
  const items = groups.flatMap(([, group]) => group);
  const current = Math.min(active, Math.max(0, items.length - 1));

  function choose(index: number) {
    const item = items[index];
    if (!item) return;
    onClose();
    router.push(item.href);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) return;
      const next = (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      setActive(next);
      list.current?.querySelector(`[data-i="${next}"]`)?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(current);
    } else if (event.key === "Escape") {
      onClose();
    }
  }

  let index = 0;
  return (
    <div className="palette">
      <div className="palette__backdrop" onClick={onClose} />
      <div className="palette__panel" role="dialog" aria-modal="true" aria-label="Search">
        <label className="palette__input">
          <Icon name="search" />
          <input
            ref={input}
            type="text"
            placeholder="Search questions, firms and pages…"
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items.length ? `palette-item-${current}` : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <kbd>Esc</kbd>
        </label>
        <ul className="palette__list" id="palette-list" role="listbox" ref={list}>
          {items.length === 0 ? (
            <li className="palette__empty">No results</li>
          ) : (
            groups.map(([group, groupItems]) => [
              <li className="palette__group" key={group} role="presentation">
                {group}
              </li>,
              ...groupItems.map((item) => {
                const i = index++;
                return (
                  <li
                    key={`${group}-${item.href}`}
                    id={`palette-item-${i}`}
                    className={`palette__item${i === current ? " is-active" : ""}`}
                    role="option"
                    aria-selected={i === current}
                    data-i={i}
                    onClick={() => choose(i)}
                    onMouseMove={() => setActive(i)}
                  >
                    <Icon name={item.icon} />
                    <span>{item.label}</span>
                    {item.meta && <small>{item.meta}</small>}
                  </li>
                );
              }),
            ])
          )}
        </ul>
        <div className="palette__foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
        </div>
      </div>
    </div>
  );
}
