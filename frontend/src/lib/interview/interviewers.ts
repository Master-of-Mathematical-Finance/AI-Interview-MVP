/** Which of our server's realtime models runs the live interviewer (`interviewer` in the voice endpoints). */
export const INTERVIEWERS = ["standard", "mini"] as const;
export type Interviewer = (typeof INTERVIEWERS)[number];
export const DEFAULT_INTERVIEWER: Interviewer = "standard";

/** The one a link or storage names, if it does. */
export const namedInterviewer = (name: unknown): Interviewer | undefined => INTERVIEWERS.find((i) => i === name);

const CHOSEN = "superday.interviewer";
/** The interviewer the student chose last in this browser, if it lets us remember. */
export const readInterviewer = (): Interviewer => {
  try {
    return namedInterviewer(localStorage.getItem(CHOSEN)) ?? DEFAULT_INTERVIEWER;
  } catch {
    return DEFAULT_INTERVIEWER;
  }
};
export const rememberInterviewer = (interviewer: Interviewer) => {
  try {
    localStorage.setItem(CHOSEN, interviewer);
  } catch {}
};
