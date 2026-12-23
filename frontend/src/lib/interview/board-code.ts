/** Code shown with a hint or key point. */
export interface BoardCode {
  /** What it is written in, as the interviewer named it ("python"). */
  language: string;
  source: string;
}

/** The longest code on the board: more than the 12 lines asked for, and still an example. */
const MAX_CODE_LINES = 20;
const MAX_CODE_CHARS = 1200;

/** Code as it goes on the board: as written, without blank lines around it. "" if there is none, null if it is too long. */
export function tidyCode(code: string): string | null {
  const source = code
    .replace(/\r\n?/g, "\n")
    // The model may fence it itself.
    .replace(/^\s*```[^\n]*\n([\s\S]*?)\n?[ \t]*```\s*$/, "$1")
    .replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");
  if (!source.trim()) return "";
  return source.length > MAX_CODE_CHARS || source.split("\n").length > MAX_CODE_LINES ? null : source;
}

/** A language's name as it is saved: "Python " → "python". "" if it names none. */
export const tidyLanguage = (language: string) => language.toLowerCase().replace(/[^a-z0-9+#]/g, "");

/** A point's text and its code as one text, the way it is saved: the code in a Markdown fence. */
export const withCode = (text: string, { language, source }: BoardCode) =>
  `${text}\n\`\`\`${language}\n${source}\n\`\`\``;

/** The two parts of a saved point. The text is one line, so the fence after it is the code's, whatever the code holds. */
export function splitCode(content: string): { text: string; code?: BoardCode } {
  const [, text, language, source] = /^([^\n]*)\n```([a-z0-9+#]+)\n([\s\S]*)\n```$/.exec(content) ?? [];
  return source === undefined ? { text: content } : { text, code: { language, source } };
}

const NAMES: Record<string, string> = { cpp: "C++", "c++": "C++", sql: "SQL", javascript: "JavaScript" };

/** "python" → "Python": a code's language as it is shown. */
export const languageName = (language: string) => NAMES[language] ?? language[0].toUpperCase() + language.slice(1);
