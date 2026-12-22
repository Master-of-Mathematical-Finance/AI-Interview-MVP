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
