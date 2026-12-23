"use client";

/* eslint-disable @next/next/no-img-element -- small firm logos sized by the prototype's CSS */
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { FluidMarks, NumberFlow, Ring } from "@/components/bank-ui";
import { MathText } from "@/components/math-text";
import { QuestionModal } from "@/components/question-modal";
import { DisplayTitle } from "@/components/ui/display-title";
import { Icon, type IconName } from "@/components/ui/icons";
import { Select } from "@/components/ui/select";
import { originOf, useMarkAction } from "@/components/use-mark-action";
import { type BankQuestion, TOPICS, firmInitial, firmLogo, topicName } from "@/lib/bank";
import {
  type BankFilters,
  EMPTY_FILTERS,
  type MarkSets,
  type Sort,
  STATUS_LABEL,
  type Status,
  activeChips,
  countBy,
  filterQuestions,
  groupByFirm,
  firmsOf,
  matchesStatus,
  removeChip,
  toggle,
} from "@/lib/bank-filter";
import { type BankApi, type MarkKind, bankApi, useBank } from "@/lib/use-bank";

const STATUS_ICON: Record<Status, IconName> = {
  all: "layers",
  todo: "clock",
  solved: "check",
  saved: "bookmark",
};
const STATUSES = Object.keys(STATUS_ICON) as Status[];
const SORTS = [
  { value: "firm", label: "By firm" },
  { value: "topic", label: "By topic" },
] as const;
const FIRMS_SHOWN = 5;
const details = (...parts: (string | null | false)[]) => parts.filter((p): p is string => Boolean(p));

/** Filters from the URL (?topic=, ?firm=, ?status=), e.g. links from Your prep. */
function initialFilters(params: URLSearchParams | null): BankFilters {
  if (!params) return EMPTY_FILTERS;
  const status = params.get("status");
  const topic = params.get("topic");
  const firm = params.get("firm");
  return {
    ...EMPTY_FILTERS,
    status: status && status in STATUS_ICON ? (status as Status) : "all",
    topics: topic ? new Set([topic]) : new Set(),
    firms: firm ? new Set([firm]) : new Set(),
  };
}

function FirmLogo({ firm }: { firm: string }) {
  const logo = firmLogo(firm);
  return logo ? (
    <img className="firm-logo" src={logo.src} alt="" loading="lazy" />
  ) : (
    <span className="firm-logo firm-logo--text" aria-hidden="true">
      {firmInitial(firm)}
    </span>
  );
}

function QuestionCard({
  q,
  details,
  marks,
  onOpen,
  onMark,
}: {
  q: BankQuestion;
  /** Firm, role and round: those its heading doesn't say already. */
  details: string[];
  marks: MarkSets;
  onOpen: () => void;
  onMark: (kind: MarkKind, button: Element) => void;
}) {
  const solved = marks.solved.has(q.id);
  const saved = marks.saved.has(q.id);
  return (
    <article
      className={`qcard${solved ? " is-solved" : ""}`}
      tabIndex={0}
      aria-label={q.prompt}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) onOpen();
      }}
    >
      <div className="qcard__main">
        <h3 className="qcard__title">
          <MathText text={q.prompt} />
        </h3>
        <div className="qcard__meta">
          <span className="tag tag--topic" data-topic={q.topic}>
            {topicName(q.topic)}
          </span>
          {details.length ? <span>{details.join(" · ")}</span> : null}
        </div>
      </div>
      <div className="qcard__side">
        <div className="qcard__actions">
          <button
            type="button"
            className={`mini-btn mini-btn--solved${solved ? " is-on" : ""}`}
            title={solved ? "Solved" : "Mark solved"}
            aria-label="Mark solved"
            aria-pressed={solved}
            onClick={(event) => {
              event.stopPropagation();
              onMark("solved", event.currentTarget);
            }}
          >
            <Icon name="check" />
          </button>
          <button
            type="button"
            className={`mini-btn${saved ? " is-on" : ""}`}
            title={saved ? "Saved" : "Save"}
            aria-label="Save"
            aria-pressed={saved}
            onClick={(event) => {
              event.stopPropagation();
              onMark("saved", event.currentTarget);
            }}
          >
            <Icon name="bookmark" />
          </button>
        </div>
      </div>
    </article>
  );
}

export function QuestionBank({ api = bankApi }: { api?: BankApi }) {
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const searchParams = useSearchParams();
  const bank = useBank("interview", api);
  const mark = useMarkAction(bank);
  const [filters, setFilters] = useState<BankFilters>(() => initialFilters(searchParams));
  const [firmQuery, setFirmQuery] = useState("");
  const [firmsOpen, setFirmsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const listTop = useRef<HTMLDivElement>(null);
  const query = useDeferredValue(filters.query);

  const questions = useMemo(() => (bank.load.state === "ready" ? bank.load.questions : []), [bank.load]);
  const filtered = useMemo(
    () => filterQuestions(questions, { ...filters, query }, bank.marks),
    [questions, filters, query, bank.marks],
  );
  // By topic, firms alternate: one list, where each question names its own.
  const groups = useMemo(
    () =>
      filters.sort === "firm" ? groupByFirm(filtered) : [{ firm: null, role: null, round: null, questions: filtered }],
    [filtered, filters.sort],
  );
  const topicCounts = useMemo(() => countBy(questions, (q) => q.topic), [questions]);
  const firmCounts = useMemo(() => countBy(questions, (q) => q.firm), [questions]);
  const firms = useMemo(() => firmsOf(questions), [questions]);
  const visibleFirms = firms.filter((f) => f.toLowerCase().includes(firmQuery.trim().toLowerCase()));
  const solvedCount = questions.filter((q) => bank.marks.solved.has(q.id)).length;
  const savedCount = questions.filter((q) => bank.marks.saved.has(q.id)).length;
  const pct = questions.length ? Math.round((solvedCount / questions.length) * 100) : 0;
  const chips = activeChips(filters);

  const openId = params?.id;
  const open = openId ? questions.find((q) => q.id === openId) : undefined;
  const pool = open && filtered.includes(open) ? filtered : questions;

  // "/" jumps to the search box, as in the prototype.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || target?.closest("input, textarea, select, [contenteditable]")) return;
      if (openId) return;
      event.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openId]);

  /** After a filter change, bring the top of the list back into view. */
  const update = (next: BankFilters) => {
    setFilters(next);
    const top = listTop.current;
    if (!top) return;
    const navH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-h")) || 64;
    const y = top.getBoundingClientRect().top + window.scrollY - navH - 20;
    if (window.scrollY > y) window.scrollTo({ top: y, behavior: "instant" });
  };

  // Opening pushes a history entry and prev/next replace it, so closing can go back
  // to the list; a question opened from a link closes to the list instead.
  const openedHere = useRef(false);
  const openQuestion = (id: string) => {
    openedHere.current = true;
    router.push(`/questions/${id}`, { scroll: false });
  };
  const goTo = (id: string) => router.replace(`/questions/${id}`, { scroll: false });
  const close = () => {
    if (openedHere.current) router.back();
    else router.replace("/questions", { scroll: false });
    openedHere.current = false;
  };

  return (
    <section className="view" data-view="questions">
      <div className="container">
        <header className="page-head">
          <DisplayTitle>Interview questions.</DisplayTitle>
          <p className="lede lede--wide">
            Questions MMF ’27 students were asked in real interviews, by firm, role and round.
          </p>
        </header>

        <div className="bank" ref={listTop}>
          <aside className={`bank__filters${filtersOpen ? " is-open" : ""}`} id="bank-filters" aria-label="Filters">
            <div className="progress-mini">
              <span className="progress-mini__ring">
                <Ring pct={pct}>{pct}%</Ring>
              </span>
              <div>
                <b>
                  <NumberFlow value={solvedCount} /> / {questions.length} solved
                </b>
                <small>
                  <NumberFlow value={savedCount} /> saved · synced to your account
                </small>
              </div>
            </div>

            <div className="filter-group">
              <h4 id="topic-filter">Topic</h4>
              <div className="check-list fluid" role="group" aria-labelledby="topic-filter">
                <FluidMarks rowSelector=".check" />
                {TOPICS.filter((t) => topicCounts.has(t.id)).map((t) => (
                  <label className="check" data-topic={t.id} key={t.id}>
                    <input
                      type="checkbox"
                      checked={filters.topics.has(t.id)}
                      onChange={() => update({ ...filters, topics: toggle(filters.topics, t.id) })}
                    />
                    <span className="check__box">
                      <Icon name="check" />
                    </span>
                    <span className="topic-dot" />
                    {t.name}
                    <span className="check__count">{topicCounts.get(t.id)}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="filter-group">
              <h4 id="firm-filter">Firm</h4>
              <label className="firm-search">
                <Icon name="search" />
                <input
                  type="search"
                  placeholder="Search firms"
                  aria-label="Search firms"
                  autoComplete="off"
                  value={firmQuery}
                  onChange={(event) => setFirmQuery(event.target.value)}
                />
              </label>
              <div
                className={`check-list firm-list fluid${firmsOpen ? " is-expanded" : ""}${firmQuery.trim() ? " is-searching" : ""}`}
                role="group"
                aria-labelledby="firm-filter"
              >
                <FluidMarks rowSelector=".check" />
                {visibleFirms.map((firm) => {
                  return (
                    <label className="check" key={firm}>
                      <input
                        type="checkbox"
                        checked={filters.firms.has(firm)}
                        onChange={() => update({ ...filters, firms: toggle(filters.firms, firm) })}
                      />
                      <span className="check__box">
                        <Icon name="check" />
                      </span>
                      <FirmLogo firm={firm} />
                      <span className="check__name">{firm}</span>
                      <span className="check__count">{firmCounts.get(firm)}</span>
                    </label>
                  );
                })}
                {visibleFirms.length === 0 ? <p className="firm-list__none muted small">No firms match.</p> : null}
              </div>
              {firmQuery.trim() || firms.length <= FIRMS_SHOWN ? null : (
                <button className="link-btn firm-more" type="button" onClick={() => setFirmsOpen((v) => !v)}>
                  {firmsOpen ? "Show fewer" : `Show all ${firms.length} firms`}
                </button>
              )}
            </div>

            <div className="filter-group">
              <h4 id="status-filter">Status</h4>
              <div className="radio-list fluid" role="radiogroup" aria-labelledby="status-filter">
                <FluidMarks rowSelector=".radio-row" activeSelector=".radio-row.is-active" version={filters.status} />
                {STATUSES.map((status) => {
                  const on = filters.status === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className={`radio-row${on ? " is-active" : ""}`}
                      onClick={() => update({ ...filters, status })}
                    >
                      <Icon name={STATUS_ICON[status]} />
                      <span>{STATUS_LABEL[status]}</span>
                      <span className="radio-row__n">
                        <NumberFlow value={questions.filter((q) => matchesStatus(q, status, bank.marks)).length} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <button
              className="btn btn--subtle btn--block"
              type="button"
              onClick={() => update({ ...EMPTY_FILTERS, sort: filters.sort })}
            >
              Reset filters
            </button>
          </aside>

          <div className="bank__main">
            <div className="bank__toolbar">
              <label className="search-input">
                <Icon name="search" />
                <input
                  ref={search}
                  type="search"
                  placeholder="Search questions, topics, firms…"
                  aria-label="Search questions"
                  autoComplete="off"
                  value={filters.query}
                  onChange={(event) => setFilters({ ...filters, query: event.target.value })}
                />
                <kbd>/</kbd>
              </label>
              <button
                className="btn btn--subtle bank__filter-toggle"
                type="button"
                aria-expanded={filtersOpen}
                aria-controls="bank-filters"
                onClick={() => setFiltersOpen((v) => !v)}
              >
                <Icon name="filter" /> Filters
              </button>
              <Select
                compact
                label="Sort"
                value={filters.sort}
                options={SORTS}
                onChange={(sort: Sort) => setFilters({ ...filters, sort })}
              />
              <button
                className="btn btn--ghost"
                type="button"
                disabled={questions.length === 0}
                onClick={() => {
                  const from = filtered.length ? filtered : questions;
                  openQuestion(from[Math.floor(Math.random() * from.length)].id);
                }}
              >
                <Icon name="shuffle" /> Random
              </button>
            </div>
            <div className="bank__summary">
              <span aria-live="polite">
                {bank.load.state === "ready" ? `${filtered.length} question${filtered.length === 1 ? "" : "s"}` : ""}
              </span>
              <div className="active-filters">
                {chips.map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    aria-label={`Remove filter ${chip.label}`}
                    onClick={() => update(removeChip(filters, chip.key))}
                  >
                    {chip.label}
                    <Icon name="x" />
                  </button>
                ))}
              </div>
            </div>

            <div className="q-list">
              {bank.load.state === "loading" ? (
                <p className="muted" role="status">
                  Loading questions…
                </p>
              ) : bank.load.state === "error" ? (
                <div className="empty" role="alert">
                  <h4>Couldn’t load the questions</h4>
                  <p>{bank.load.message}</p>
                  <button className="btn btn--ghost" type="button" onClick={bank.retry}>
                    Try again
                  </button>
                </div>
              ) : filtered.length === 0 ? (
                <div className="empty">
                  <h4>No questions match these filters</h4>
                  <p>Try removing a filter, or add a question you were asked.</p>
                  <button
                    className="btn btn--ghost"
                    type="button"
                    onClick={() => update({ ...EMPTY_FILTERS, sort: filters.sort })}
                  >
                    Reset filters
                  </button>
                </div>
              ) : (
                groups.map((group) => (
                  <section key={group.firm ?? "all"} className="q-group">
                    {group.firm ? (
                      <h2 className="q-group__head">
                        <FirmLogo firm={group.firm} />
                        <span>
                          {group.firm} <small>{details(group.role, group.round).join(" · ")}</small>
                        </span>
                      </h2>
                    ) : null}
                    <div className="q-group__list">
                      {group.questions.map((q) => (
                        <QuestionCard
                          key={q.id}
                          q={q}
                          details={details(
                            q.firm !== group.firm && q.firm,
                            q.role !== group.role && q.role,
                            q.round !== group.round && q.round,
                          )}
                          marks={bank.marks}
                          onOpen={() => openQuestion(q.id)}
                          onMark={(kind, button) => mark(q.id, kind, originOf(button))}
                        />
                      ))}
                    </div>
                  </section>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {open ? (
        <QuestionModal
          question={open}
          pool={pool}
          marks={bank.marks}
          onToggle={(kind, button) => mark(open.id, kind, originOf(button))}
          onGo={goTo}
          onPractise={() => router.push(`/interview?practise=${encodeURIComponent(open.id)}`)}
          onClose={close}
        />
      ) : null}
    </section>
  );
}
