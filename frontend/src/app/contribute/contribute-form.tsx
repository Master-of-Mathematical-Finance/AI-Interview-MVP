"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

import { DifficultyPill } from "@/components/bank-ui";
import { MathText } from "@/components/math-text";
import { FollowUps } from "@/components/question-modal";
import { Combobox } from "@/components/ui/combobox";
import { Icon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api";
import { TOPICS, topicName } from "@/lib/bank";
import { contributeApi, type ContributeApi, type SubmissionDifficulty, type SubmissionInput } from "@/lib/account-api";

const ROUNDS = [
  "Online assessment",
  "Video interview",
  "HR screen",
  "Phone screen",
  "First round",
  "Technical interview",
  "Coding round",
  "Case / take-home",
  "Superday",
  "Final round",
  "Other",
];

const TOPIC_OPTIONS = TOPICS.map((t) => ({ value: t.id, label: t.name }));
const ROUND_OPTIONS = [{ value: "", label: "Not sure" }, ...ROUNDS.map((r) => ({ value: r, label: r }))];
const DIFFICULTY_OPTIONS = [
  { value: "", label: "Not sure" },
  { value: "easy", label: "Easy" },
  { value: "medium", label: "Medium" },
  { value: "hard", label: "Hard" },
];
const DIFFICULTY_NUMBER: Record<SubmissionDifficulty, number> = { easy: 1, medium: 3, hard: 5 };

/** Cohorts around the current year, newest first (e.g. MMF ’27, ’26, ’25, ’24). */
export function cohortsFor(year: number): string[] {
  return [year + 1, year, year - 1, year - 2].map((y) => `MMF ’${String(y).slice(2)}`);
}

const noSubscribe = () => () => {};
const thisYear = () => new Date().getFullYear();

interface Values {
  title: string;
  prompt: string;
  topic: string;
  firm: string;
  role: string;
  round: string;
  difficulty: string;
  solution: string;
  followUps: string;
  /** null until edited: the current year. */
  year: string | null;
  cohort: string;
}

const REQUIRED = ["title", "prompt", "topic", "firm"] as const;
type Required = (typeof REQUIRED)[number];

const blank = (cohort: string): Values => ({
  title: "",
  prompt: "",
  topic: TOPICS[0].id,
  firm: "",
  role: "",
  round: "",
  difficulty: "",
  solution: "",
  followUps: "",
  year: null,
  cohort,
});

const orNull = (s: string) => s.trim() || null;
const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** The form values as the API takes them. */
export function toSubmission(v: Values, year: number | null): SubmissionInput {
  const asked = v.year == null ? NaN : parseInt(v.year, 10);
  return {
    title: v.title.trim(),
    prompt: v.prompt.trim(),
    topic: v.topic,
    firm: v.firm.trim(),
    role: orNull(v.role),
    round: orNull(v.round),
    difficulty: (orNull(v.difficulty) as SubmissionDifficulty | null) ?? null,
    solution: orNull(v.solution),
    follow_ups: lines(v.followUps).slice(0, 10),
    year_asked: Number.isFinite(asked) ? asked : v.year == null ? year : null,
    cohort: orNull(v.cohort),
  };
}

function Field({
  name,
  label,
  required = false,
  full = false,
  error,
  hint,
  children,
}: {
  name: string;
  label: string;
  required?: boolean;
  full?: boolean;
  error?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`field${full ? " field--full" : ""}${error ? " has-error" : ""}`} data-field={name}>
      <label className="field__label" htmlFor={`cf-${name}`}>
        <span>
          {label}
          {required ? <span style={{ color: "var(--neg)" }}> *</span> : null}
        </span>
      </label>
      {children}
      {hint ? <span className="field__hint">{hint}</span> : null}
      {error ? <span className="field__error">Required</span> : null}
    </div>
  );
}

function Preview({ input, onClose }: { input: SubmissionInput; onClose: () => void }) {
  const meta = [input.firm, input.round, input.year_asked].filter(Boolean);
  return (
    <Modal onClose={onClose} labelledBy="preview-title">
      <article className="qd">
        <header className="qd__head">
          <div className="qcard__meta">
            <DifficultyPill difficulty={input.difficulty ? DIFFICULTY_NUMBER[input.difficulty] : null} />
            <span className="tag tag--topic" data-topic={input.topic}>
              {topicName(input.topic)}
            </span>
          </div>
          <h2 className="qd__title" id="preview-title">
            {input.title}
          </h2>
          <div className="qcard__meta" style={{ marginTop: 12 }}>
            <Icon name="building" />
            {meta.map((m, i) => (
              <span key={i} style={{ display: "contents" }}>
                {i > 0 ? <span className="sep" /> : null}
                <span>{m}</span>
              </span>
            ))}
          </div>
        </header>
        <div className="qd__body">
          <div className="qd__prompt" style={{ whiteSpace: "pre-line" }}>
            <MathText text={input.prompt} />
          </div>
          <FollowUps items={input.follow_ups} />
        </div>
      </article>
    </Modal>
  );
}

/** `/contribute`: add a question you were asked to the shared bank. */
export function ContributeForm({ api = contributeApi }: { api?: ContributeApi }) {
  const toast = useToast();
  const year = useSyncExternalStore(noSubscribe, thisYear, () => null);
  const cohorts = cohortsFor(year ?? 2026);
  const [values, setValues] = useState<Values>(() => blank(""));
  const [errors, setErrors] = useState<Set<Required>>(new Set());
  const [firms, setFirms] = useState<string[]>([]);
  const [preview, setPreview] = useState<SubmissionInput | null>(null);
  const [sending, setSending] = useState(false);
  /** The question just added, until the next one is sent. */
  const [added, setAdded] = useState<string | null>(null);

  useEffect(() => {
    // Again once a question is added: a new firm is one to choose from then. A slower, older
    // list doesn't replace it.
    let stale = false;
    api.firms().then(
      (list) => !stale && setFirms(list),
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [api, added]);

  const cohort = values.cohort || cohorts[0];
  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    if ((REQUIRED as readonly string[]).includes(key as string)) {
      setErrors((e) => {
        if (!e.has(key as Required)) return e;
        const next = new Set(e);
        next.delete(key as Required);
        return next;
      });
    }
  };

  /** The submission, or null (with the missing fields flagged) when it isn't ready. */
  const collect = (): SubmissionInput | null => {
    const missing = new Set(REQUIRED.filter((k) => !values[k].trim()));
    setErrors(missing);
    if (missing.size) {
      toast("Fill in the required fields first", "error");
      document.getElementById(`cf-${[...missing][0]}`)?.focus();
      return null;
    }
    return toSubmission({ ...values, cohort }, year);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const input = collect();
    if (!input) return;
    setSending(true);
    setAdded(null);
    try {
      const { id } = await api.submit(input);
      setValues(blank(""));
      setAdded(id);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : null;
      // Already in the bank, or the day's limit reached: the API says which.
      if (error instanceof ApiError && (status === 409 || status === 429)) toast(error.message, "error");
      else {
        const detail = status === 422 ? "Check the fields" : "Check your connection";
        toast(`Your question wasn't added. ${detail} and try again.`, "error");
      }
    } finally {
      setSending(false);
    }
  };

  const text = (name: keyof Values, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input
      className="input"
      id={`cf-${name}`}
      name={name}
      value={name === "year" ? (values.year ?? (year ? String(year) : "")) : (values[name] as string)}
      onChange={(e) => set(name, e.target.value)}
      aria-invalid={errors.has(name as Required) || undefined}
      {...props}
    />
  );
  const area = (name: keyof Values, rows: number, placeholder: string) => (
    <textarea
      className="input"
      id={`cf-${name}`}
      name={name}
      rows={rows}
      placeholder={placeholder}
      value={values[name] as string}
      onChange={(e) => set(name, e.target.value)}
      aria-invalid={errors.has(name as Required) || undefined}
    />
  );

  return (
    <div className="contribute">
      <div className="card card--pad">
        <form className="form" noValidate onSubmit={submit} aria-label="Add a question">
          <div className="form__grid">
            <Field name="title" label="Short title" required full error={errors.has("title")}>
              {text("title", { placeholder: "e.g. Expected flips until two heads in a row", maxLength: 200 })}
            </Field>
            <Field
              name="prompt"
              label="The question"
              required
              full
              error={errors.has("prompt")}
              hint="LaTeX is supported: wrap maths in $…$"
            >
              {area("prompt", 4, "As close to word-for-word as you remember…")}
            </Field>
            <Field name="topic" label="Topic" required>
              <Select value={values.topic} options={TOPIC_OPTIONS} onChange={(v) => set("topic", v)} label="Topic" />
            </Field>
            <Field name="firm" label="Firm" required error={errors.has("firm")}>
              <Combobox
                id="cf-firm"
                value={values.firm}
                options={firms}
                onChange={(v) => set("firm", v)}
                label="Firm"
                placeholder="Choose a firm or type a new one"
                maxLength={200}
                invalid={errors.has("firm")}
              />
            </Field>
            <Field name="role" label="Role">
              {text("role", { placeholder: "e.g. Quant Trader Intern", maxLength: 200 })}
            </Field>
            <Field name="round" label="Round">
              <Select value={values.round} options={ROUND_OPTIONS} onChange={(v) => set("round", v)} label="Round" />
            </Field>
            <Field name="difficulty" label="Difficulty">
              <Select
                value={values.difficulty}
                options={DIFFICULTY_OPTIONS}
                onChange={(v) => set("difficulty", v)}
                label="Difficulty"
              />
            </Field>
            <Field
              name="solution"
              label="Your answer / solution"
              full
              hint="Kept private: nobody has checked it, so other students don't see it."
            >
              {area("solution", 5, "How you answered, and the correct approach if different…")}
            </Field>
            <Field name="followUps" label="Follow-up questions" full>
              {area("followUps", 2, "One per line")}
            </Field>
            <Field name="year" label="Year asked">
              {text("year", {
                type: "number",
                min: 2000,
                max: 2100,
                inputMode: "numeric",
              })}
            </Field>
            <Field name="cohort" label="Your cohort">
              <Select
                value={cohort}
                options={cohorts.map((c) => ({ value: c, label: c }))}
                onChange={(v) => set("cohort", v)}
                label="Your cohort"
              />
            </Field>
          </div>
          <div className="form__actions">
            <p className="muted small">Every student can see the question. Your name and cohort aren&apos;t shown.</p>
            <div className="form__btns">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  const input = collect();
                  if (input) setPreview(input);
                }}
              >
                <Icon name="eye" /> Preview
              </button>
              <button type="submit" className="btn btn--primary" disabled={sending}>
                <Icon name="send" /> {sending ? "Adding…" : "Add to the question bank"}
              </button>
            </div>
          </div>
          <div role="status">
            {added ? (
              <p className="form__added">
                <Icon name="check" />
                <span>
                  Thanks! Your question is in the bank for every student to see.{" "}
                  <Link href={`/questions/${added}`}>Open your question</Link>
                </span>
              </p>
            ) : null}
          </div>
        </form>
      </div>

      <aside className="contribute__aside">
        <div className="card card--pad notice">
          <div className="notice__icon">
            <Icon name="lock" />
          </div>
          <div>
            <h4>Respect confidentiality</h4>
            <p>
              Don&apos;t post questions from assessments you agreed not to share, and leave out anything that could
              identify an interviewer. If you&apos;re not sure, describe the type of question instead of quoting it.
            </p>
          </div>
        </div>
        <div className="card card--pad">
          <h4 className="card__title">What makes a great submission</h4>
          <ul className="ticks">
            <li>The question as close to word for word as you remember</li>
            <li>Context: the round, the format and how long you had</li>
            <li>Your answer, plus how the interviewer reacted</li>
            <li>Any follow-ups they asked</li>
          </ul>
        </div>
      </aside>
      {preview ? <Preview input={preview} onClose={() => setPreview(null)} /> : null}
    </div>
  );
}
