import { type BankQuestion, TOPICS, topicName } from "@/lib/bank";

/** Which questions the student has solved or saved, by question id. */
export interface MarkSets {
  solved: ReadonlySet<string>;
  saved: ReadonlySet<string>;
}

export type Status = "all" | "todo" | "solved" | "saved";
export type Sort = "firm" | "topic";

export interface BankFilters {
  topics: ReadonlySet<string>;
  firms: ReadonlySet<string>;
  status: Status;
  query: string;
  sort: Sort;
}

export const EMPTY_FILTERS: BankFilters = {
  topics: new Set(),
  firms: new Set(),
  status: "all",
  query: "",
  sort: "firm",
};

export const STATUS_LABEL: Record<Status, string> = {
  all: "All questions",
  todo: "To do",
  solved: "Solved",
  saved: "Saved",
};

const searchText = (q: BankQuestion) =>
  [q.prompt, q.firm, q.role, q.round, topicName(q.topic)].filter(Boolean).join(" ").toLowerCase();

export function matchesStatus(q: BankQuestion, status: Status, marks: MarkSets): boolean {
  switch (status) {
    case "todo":
      return !marks.solved.has(q.id);
    case "solved":
      return marks.solved.has(q.id);
    case "saved":
      return marks.saved.has(q.id);
    default:
      return true;
  }
}

const TOPIC_ORDER = new Map(TOPICS.map((t, i) => [t.id, i]));

/**
 * The questions that pass every filter. Every word of the search must appear in the
 * question, firm, role, round or topic. "By firm" keeps the bank's order, which is
 * already grouped by firm, role and round; "By topic" groups by topic, stably.
 */
export function filterQuestions(
  questions: readonly BankQuestion[],
  filters: BankFilters,
  marks: MarkSets,
): BankQuestion[] {
  const words = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = questions.filter(
    (q) =>
      (filters.topics.size === 0 || filters.topics.has(q.topic)) &&
      (filters.firms.size === 0 || (q.firm !== null && filters.firms.has(q.firm))) &&
      matchesStatus(q, filters.status, marks) &&
      (words.length === 0 || words.every((w) => searchText(q).includes(w))),
  );
  if (filters.sort === "topic") {
    const rank = (q: BankQuestion) => TOPIC_ORDER.get(q.topic) ?? TOPICS.length;
    return list
      .map((q, i) => [q, i] as const)
      .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j)
      .map(([q]) => q);
  }
  return list;
}

/** Counts per value, for the numbers beside each filter. */
export function countBy(
  questions: readonly BankQuestion[],
  key: (q: BankQuestion) => string | null,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const q of questions) {
    const k = key(q);
    if (k !== null) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/** Firms in the bank, A to Z (case-insensitive). */
export function firmsOf(questions: readonly BankQuestion[]): string[] {
  return [...new Set(questions.map((q) => q.firm).filter((f): f is string => Boolean(f)))].sort((a, b) =>
    a.localeCompare(b, "en", { sensitivity: "base" }),
  );
}

export type Chip = { key: string; label: string };

/** The removable chips that show which filters are on. */
export function activeChips(filters: BankFilters): Chip[] {
  return [
    ...[...filters.topics].map((t) => ({ key: `topic:${t}`, label: topicName(t) })),
    ...[...filters.firms].map((f) => ({ key: `firm:${f}`, label: f })),
    ...(filters.status !== "all" ? [{ key: `status:${filters.status}`, label: STATUS_LABEL[filters.status] }] : []),
    ...(filters.query.trim() ? [{ key: "q:", label: `“${filters.query.trim()}”` }] : []),
  ];
}

/** The filters without the chip's filter. */
export function removeChip(filters: BankFilters, key: string): BankFilters {
  const [kind, ...rest] = key.split(":");
  const value = rest.join(":");
  const without = (set: ReadonlySet<string>) => new Set([...set].filter((v) => v !== value));
  if (kind === "topic") return { ...filters, topics: without(filters.topics) };
  if (kind === "firm") return { ...filters, firms: without(filters.firms) };
  if (kind === "status") return { ...filters, status: "all" };
  if (kind === "q") return { ...filters, query: "" };
  return filters;
}

export function toggle(set: ReadonlySet<string>, value: string): Set<string> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

/** Questions listed under one heading, with the role and round they all share, if they do. */
export interface FirmGroup {
  firm: string | null;
  role: string | null;
  round: string | null;
  questions: BankQuestion[];
}

/** Neighbouring questions of the same firm, together. */
export function groupByFirm(questions: readonly BankQuestion[]): FirmGroup[] {
  const runs: BankQuestion[][] = [];
  for (const q of questions) {
    const last = runs.at(-1);
    if (last && last[0].firm === q.firm) last.push(q);
    else runs.push([q]);
  }
  return runs.map((run) => {
    const shared = (field: "role" | "round") => (run.every((q) => q[field] === run[0][field]) ? run[0][field] : null);
    return { firm: run[0].firm, role: shared("role"), round: shared("round"), questions: run };
  });
}
