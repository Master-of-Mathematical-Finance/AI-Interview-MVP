import { useSyncExternalStore } from "react";

/**
 * The student's own OpenAI key. It is kept for this browser tab only
 * (`sessionStorage`), sent only to our API, and cleared on sign-out.
 */

const STORAGE = "superday.openai-key";
const OWNER = "superday.openai-key-user";
/** Where the key is entered. */
export const KEY_HREF = "/interview#openai-key";

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export const readOpenAIKey = (): string | null => sessionStorage.getItem(STORAGE);

export function saveOpenAIKey(key: string): void {
  sessionStorage.setItem(STORAGE, key);
  changed();
}

export function clearOpenAIKey(): void {
  sessionStorage.removeItem(STORAGE);
  changed();
}

/** Who is signed in: a key kept while someone else was is removed. */
export function keepOpenAIKeyFor(userId: string): void {
  if (sessionStorage.getItem(OWNER) !== userId) clearOpenAIKey();
  sessionStorage.setItem(OWNER, userId);
}

/** The header our API reads the key from; none without a key. */
export function openAIKeyHeader(key = readOpenAIKey()): Record<string, string> {
  return key ? { "X-OpenAI-Key": key } : {};
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useOpenAIKey = () => useSyncExternalStore(subscribe, readOpenAIKey, () => null);
