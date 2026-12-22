/** OpenAI's built-in realtime voices (the read-aloud fallback takes the same list). */
export const VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;
export type Voice = (typeof VOICES)[number];
/** OpenAI recommends marin and cedar for the best quality. */
export const DEFAULT_VOICE: Voice = "marin";
export const RECOMMENDED_VOICES: readonly Voice[] = ["marin", "cedar"];

/** "Marin (recommended)" */
export const voiceName = (voice: Voice) =>
  `${voice[0].toUpperCase()}${voice.slice(1)}${RECOMMENDED_VOICES.includes(voice) ? " (recommended)" : ""}`;

const CHOSEN = "superday.voice";
/** The voice the student chose last in this browser, if it lets us remember. */
export const readVoice = (): Voice => {
  try {
    return VOICES.find((v) => v === localStorage.getItem(CHOSEN)) ?? DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
};
export const rememberVoice = (voice: Voice) => {
  try {
    localStorage.setItem(CHOSEN, voice);
  } catch {}
};
