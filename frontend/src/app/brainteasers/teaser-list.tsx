"use client";

/* eslint-disable @next/next/no-img-element -- remote photo sized by the prototype's CSS */
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMemo, useRef } from "react";

import { DifficultyPill } from "@/components/bank-ui";
import { QuestionModal } from "@/components/question-modal";
import { DisplayTitle } from "@/components/ui/display-title";
import { Icon } from "@/components/ui/icons";
import { originOf, useMarkAction } from "@/components/use-mark-action";
import { type BankApi, bankApi, useBank } from "@/lib/use-bank";

const PHOTO =
  "https://images.unsplash.com/photo-1586165368502-1bad197a6461?auto=format&fit=crop&q=80&w=900";

export function TeaserList({ api = bankApi }: { api?: BankApi }) {
  const router = useRouter();
  const params = useParams<{ id?: string }>();
  const bank = useBank("brainteaser", api);
  const mark = useMarkAction(bank);
  const teasers = useMemo(
    () => (bank.load.state === "ready" ? bank.load.questions : []),
    [bank.load],
  );
  const solved = teasers.filter((q) => bank.marks.solved.has(q.id)).length;
  const open = params?.id ? teasers.find((q) => q.id === params.id) : undefined;

  // Links push a history entry, so closing goes back; a direct visit closes to the list.
  const openedHere = useRef(false);
  const close = () => {
    if (openedHere.current) router.back();
    else router.replace("/brainteasers", { scroll: false });
    openedHere.current = false;
  };

  return (
    <section className="view" data-view="brainteasers">
      <div className="container">
        <header className="page-head page-head--photo">
          <div>
            <DisplayTitle>Brain teasers.</DisplayTitle>
            <p className="lede">
              The classics trading and research desks still ask. Try each one before you open the
              solution.
            </p>
            <p className="bt-count">
              {bank.load.state === "ready" ? `${solved} of ${teasers.length} solved` : ""}
            </p>
          </div>
          <img className="page-head__img" src={PHOTO} alt="" />
        </header>

        {bank.load.state === "loading" ? (
          <p className="muted" role="status">
            Loading brain teasers…
          </p>
        ) : bank.load.state === "error" ? (
          <div className="empty" role="alert">
            <h4>Couldn’t load the brain teasers</h4>
            <p>{bank.load.message}</p>
            <button className="btn btn--ghost" type="button" onClick={bank.retry}>
              Try again
            </button>
          </div>
        ) : (
          <ol className="bt-list">
            {teasers.map((q, i) => {
              const done = bank.marks.solved.has(q.id);
              return (
                <li key={q.id}>
                  <Link
                    className={`bt-row${done ? " is-solved" : ""}`}
                    href={`/brainteasers/${q.id}`}
                    scroll={false}
                    onClick={() => {
                      openedHere.current = true;
                    }}
                  >
                    <span className="bt-row__n">{String(i + 1).padStart(2, "0")}</span>
                    <span className="bt-row__title">{q.title}</span>
                    <DifficultyPill difficulty={q.difficulty} />
                    <span
                      className="bt-row__check"
                      title={done ? "Solved" : "Not solved yet"}
                      aria-label={done ? "Solved" : "Not solved yet"}
                      role="img"
                    >
                      <Icon name="check" />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {open ? (
        <QuestionModal
          question={open}
          pool={teasers}
          marks={bank.marks}
          onToggle={(kind, button) => mark(open.id, kind, originOf(button))}
          onGo={(id) => router.replace(`/brainteasers/${id}`, { scroll: false })}
          onPractise={() => router.push(`/interview?practise=${encodeURIComponent(open.id)}`)}
          onClose={close}
        />
      ) : null}
    </section>
  );
}
