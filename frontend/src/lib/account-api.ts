import type { BankQuestion, CatalogSummary, QuestionMark } from "@/lib/bank";
import type { Progress } from "@/lib/interview/api";
import { authedApiFetch } from "@/lib/supabase/authed-fetch";

/** The signed-in student, from `GET /api/v1/me`. */
export interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  cohort: string | null;
}

export interface AccountApi {
  profile(): Promise<Profile>;
  marks(): Promise<QuestionMark[]>;
  /** Every interview question and brain teaser, for titles and the total. */
  questions(): Promise<BankQuestion[]>;
  progress(): Promise<Progress>;
}

export const accountApi: AccountApi = {
  profile: () => authedApiFetch<Profile>("/api/v1/me"),
  marks: () => authedApiFetch<QuestionMark[]>("/api/v1/me/marks"),
  questions: () => authedApiFetch<BankQuestion[]>("/api/v1/questions?source=interview&source=brainteaser"),
  progress: () => authedApiFetch<Progress>("/api/v1/me/progress"),
};

export type SubmissionDifficulty = "easy" | "medium" | "hard";

/** A question to add to the shared bank (`POST /api/v1/submissions`). */
export interface SubmissionInput {
  title: string;
  prompt: string;
  topic: string;
  firm: string;
  role: string | null;
  round: string | null;
  difficulty: SubmissionDifficulty | null;
  solution: string | null;
  follow_ups: string[];
  year_asked: number | null;
  cohort: string | null;
}

export interface Submission {
  /** The new question's id too. */
  id: string;
  status: "pending" | "accepted" | "rejected";
  created_at: string;
}

export interface ContributeApi {
  /** Firm names for the suggestions list. */
  firms(): Promise<string[]>;
  submit(input: SubmissionInput): Promise<Submission>;
}

export const contributeApi: ContributeApi = {
  firms: async () => (await authedApiFetch<CatalogSummary>("/api/v1/catalog/summary")).firms,
  submit: (input) => authedApiFetch<Submission>("/api/v1/submissions", { method: "POST", body: JSON.stringify(input) }),
};
