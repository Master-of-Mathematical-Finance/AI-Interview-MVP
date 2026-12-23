"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { SignOutButton } from "@/components/sign-out-button";
import { DisplayTitle } from "@/components/ui/display-title";
import { questionHref, questionLabel, topicName, type BankQuestion, type QuestionMark } from "@/lib/bank";
import { accountApi, type AccountApi, type Profile } from "@/lib/account-api";
import type { ProgressPoint } from "@/lib/interview/api";
import { outOf100, plainText } from "@/lib/interview/call";

interface Prep {
  profile: Profile;
  marks: QuestionMark[];
  questions: BankQuestion[];
  sessions: ProgressPoint[];
}

const shortDate = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric" });

/** "Hi, Ada." from the display name, or from the email when there is none. */
export function firstName(profile: Pick<Profile, "display_name" | "email">): string {
  const name = profile.display_name?.trim();
  if (name) return name.split(/\s+/)[0];
  const local = profile.email.split("@")[0].split(/[._-]/)[0];
  return local ? local[0].toUpperCase() + local.slice(1) : "there";
}

function Stat({ value, total, label }: { value: number; total?: number; label: string }) {
  return (
    <div className="acc-stat">
      <b>
        {value}
        {total != null ? <small>/{total}</small> : null}
      </b>
      <span>{label}</span>
    </div>
  );
}

function PrepView({ prep }: { prep: Prep }) {
  const byId = new Map(prep.questions.map((q) => [q.id, q]));
  const solved = prep.marks.filter((m) => m.solved && byId.has(m.question_id));
  const saved = prep.marks
    .filter((m) => m.saved && byId.has(m.question_id))
    .toSorted((a, b) => (b.saved_at ?? "").localeCompare(a.saved_at ?? ""));
  const sessions = prep.sessions.toSorted((a, b) => b.started_at.localeCompare(a.started_at));
  const meta = [prep.profile.cohort, prep.profile.email].filter(Boolean).join(" · ");

  return (
    <>
      <header className="page-head account-head">
        <div>
          <DisplayTitle>{`Hi, ${firstName(prep.profile)}.`}</DisplayTitle>
          <p className="lede">{meta}</p>
        </div>
        <SignOutButton />
      </header>
      <div className="acc-stats">
        <Stat value={solved.length} total={prep.questions.length} label="questions solved" />
        <Stat value={saved.length} label="saved for later" />
        <Stat value={sessions.length} label="mock interviews" />
      </div>
      <div className="acc-cols">
        <section aria-labelledby="acc-saved">
          <h2 className="acc-h" id="acc-saved">
            Saved questions
          </h2>
          <ul className="acc-list">
            {saved.length ? (
              saved.slice(0, 8).map((m) => {
                const q = byId.get(m.question_id)!;
                return (
                  <li key={q.id}>
                    <Link href={questionHref(q)}>
                      <span>{plainText(questionLabel(q))}</span>
                      <span className="muted small">{q.firm ?? topicName(q.topic)}</span>
                    </Link>
                  </li>
                );
              })
            ) : (
              <li className="acc-empty">
                Nothing saved yet. Use <b>Save</b> on any question.
              </li>
            )}
          </ul>
        </section>
        <section aria-labelledby="acc-sessions">
          <h2 className="acc-h" id="acc-sessions">
            Recent mock interviews
          </h2>
          <ul className="acc-list">
            {sessions.length ? (
              sessions.slice(0, 6).map((s) => {
                const n = s.answered_count || s.question_count;
                return (
                  <li key={s.session_id}>
                    <Link href={`/interview/${encodeURIComponent(s.session_id)}`}>
                      <span>{s.track_name}</span>
                      <span className="muted small">
                        {n} question{n === 1 ? "" : "s"} · {shortDate.format(new Date(s.started_at))} ·{" "}
                        <b>{outOf100(s.overall_score)}</b>/100
                      </span>
                    </Link>
                  </li>
                );
              })
            ) : (
              <li className="acc-empty">
                No mock interviews yet. <Link href="/interview">Start one</Link>.
              </li>
            )}
          </ul>
        </section>
      </div>
    </>
  );
}

type Load = { kind: "loading" } | { kind: "error" } | { kind: "ready"; prep: Prep };

/** `/account`: the student's progress in one place. */
export function AccountView({ api = accountApi }: { api?: AccountApi }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });

  const fetchPrep = useCallback(
    async () =>
      Promise.all([api.profile(), api.marks(), api.questions(), api.progress()]).then(
        ([profile, marks, questions, progress]): Prep => ({
          profile,
          marks,
          questions,
          sessions: progress.sessions,
        }),
      ),
    [api],
  );

  useEffect(() => {
    let live = true;
    fetchPrep().then(
      (prep) => live && setLoad({ kind: "ready", prep }),
      () => live && setLoad({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [fetchPrep]);

  if (load.kind === "ready") return <PrepView prep={load.prep} />;
  return (
    <header className="page-head account-head">
      <div>
        <DisplayTitle>Your prep.</DisplayTitle>
        {load.kind === "error" ? (
          <p className="lede" role="alert">
            Couldn&apos;t load your prep.{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setLoad({ kind: "loading" });
                fetchPrep().then(
                  (prep) => setLoad({ kind: "ready", prep }),
                  () => setLoad({ kind: "error" }),
                );
              }}
            >
              Try again
            </button>
          </p>
        ) : (
          <p className="lede">Loading your prep…</p>
        )}
      </div>
      <SignOutButton />
    </header>
  );
}
