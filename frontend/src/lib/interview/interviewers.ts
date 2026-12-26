/** Which of our server's realtime models runs the live interviewer (`interviewer` in the voice endpoints). */
export const INTERVIEWERS = ["standard", "mini"] as const;
export type Interviewer = (typeof INTERVIEWERS)[number];
export const DEFAULT_INTERVIEWER: Interviewer = "standard";

/** The one named, in a link or in storage, or the default. */
export const toInterviewer = (name: unknown): Interviewer =>
  INTERVIEWERS.find((i) => i === name) ?? DEFAULT_INTERVIEWER;

const CHOSEN = "superday.interviewer";
/** The interviewer the student chose last in this browser, if it lets us remember. */
export const readInterviewer = (): Interviewer => {
  try {
    return toInterviewer(localStorage.getItem(CHOSEN));
  } catch {
    return DEFAULT_INTERVIEWER;
  }
};
export const rememberInterviewer = (interviewer: Interviewer) => {
  try {
    localStorage.setItem(CHOSEN, interviewer);
  } catch {}
};
