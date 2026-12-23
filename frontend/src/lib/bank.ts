import type { IconName } from "@/components/ui/icons";

/**
 * The MMF question bank as the API serves it (`/api/v1/questions`, `/api/v1/tracks`),
 * plus the display metadata the Superday UI uses for each topic and firm.
 */

export type QuestionSource = "interview" | "mock" | "brainteaser" | "practice";

export interface BankQuestion {
  id: string;
  slug: string | null;
  source: QuestionSource;
  topic: string;
  difficulty: number | null;
  prompt: string;
  firm: string | null;
  role: string | null;
  round: string | null;
  title: string | null;
  hint: string | null;
  solution: string | null;
  /** What an interviewer is likely to ask next (brain teasers for now). */
  follow_ups?: string[];
}

export interface BankTrack {
  id: string;
  slug: string;
  name: string;
  kind: "role" | "firm" | "topic";
  description: string | null;
  position: number;
  question_count: number;
}

export interface CatalogSummary {
  interview_questions: number;
  brain_teasers: number;
  firms: string[];
}

export interface QuestionMark {
  question_id: string;
  solved: boolean;
  saved: boolean;
  solved_at: string | null;
  saved_at: string | null;
}

export interface TopicMeta {
  id: string;
  name: string;
  icon: IconName;
}

/** The bank's categories in display order, then the brain teasers. */
export const TOPICS: TopicMeta[] = [
  { id: "behavioral", name: "Behavioural", icon: "users" },
  { id: "markets", name: "Markets", icon: "globe" },
  { id: "finance", name: "Finance", icon: "briefcase" },
  { id: "investments", name: "Investments & Portfolio", icon: "pie" },
  { id: "quant", name: "Quant", icon: "sigma" },
  { id: "coding", name: "Coding", icon: "code" },
  { id: "brainteasers", name: "Brain teasers", icon: "bulb" },
];

export const MIXED: TopicMeta = { id: "mixed", name: "Mixed", icon: "grid" };

const TOPIC_BY_ID = new Map(TOPICS.map((t) => [t.id, t]));

export function topicMeta(id: string): TopicMeta {
  if (id === MIXED.id) return MIXED;
  return (
    TOPIC_BY_ID.get(id) ?? {
      id,
      name: id.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      icon: "book",
    }
  );
}

export const topicName = (id: string) => topicMeta(id).name;

export type Difficulty = "easy" | "medium" | "hard";

/** Brain teasers store difficulty 1–5; the UI shows easy / medium / hard. */
export function difficultyLevel(difficulty: number | null): Difficulty | null {
  if (difficulty == null) return null;
  if (difficulty <= 2) return "easy";
  if (difficulty === 3) return "medium";
  return "hard";
}

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
};

// Logo files in public/logos. "wide" ones are wordmarks, shown at a fixed height.
const LOGOS: [RegExp, string, boolean?][] = [
  [/^AON/, "aon.png"],
  [/^BMO/, "bmo.svg", true],
  [/^CIBC/, "cibc.png"],
  [/^Cortland/, "cortland.png"],
  [/^Deloitte/, "deloitte.png"],
  [/HOOPP/, "hoopp.svg", true],
  [/\bIMCO\b/, "imco.svg", true],
  [/^Manulife/, "manulife.png"],
  [/^National Bank/, "nbf.png"],
  [/^OMERS/, "omers.png"],
  [/^OPTrust/, "optrust.png"],
  [/OTPP/, "otpp.png"],
  [/^PICTON/i, "picton.png"],
  [/^Purpose/, "purpose.png"],
  [/^PwC/, "pwc.png"],
  [/^RBC/, "rbc.svg"],
  [/^Sagard/, "sagard.png"],
  [/^Scotiabank/, "scotia.svg"],
  [/^TD\b/, "td.png"],
];

export interface FirmLogo {
  src: string;
  wide: boolean;
}

export function firmLogo(name: string): FirmLogo | null {
  const hit = LOGOS.find(([pattern]) => pattern.test(name));
  return hit ? { src: `/logos/${hit[1]}`, wide: Boolean(hit[2]) } : null;
}

/** The first letter, for firms without a logo file. A student may have typed the name, in any case or script. */
export const firmInitial = (name: string) => name.match(/\p{L}/u)?.[0].toUpperCase() ?? "?";

/** Where a question opens: brain teasers have their own page. */
export function questionHref(question: Pick<BankQuestion, "id" | "source">): string {
  return question.source === "brainteaser" ? `/brainteasers/${question.id}` : `/questions/${question.id}`;
}

/** A short label for lists: the brain teaser's title, otherwise the question itself. */
export const questionLabel = (q: Pick<BankQuestion, "title" | "prompt">) => q.title ?? q.prompt;
