import { useSyncExternalStore } from "react";

import { ApiError } from "@/lib/api";
import type { Voice } from "@/lib/interview/api";

/**
 * The student's own OpenAI key. It is kept for this browser tab only
 * (`sessionStorage`), sent only to our API, and cleared on sign-out.
 */

const STORAGE = "superday.openai-key";
const OWNER = "superday.openai-key-session";
/** Where the key is entered; saving one there goes back to this interview. */
export const keyHref = (sessionId: string, voice: Voice, pointsFrom?: string) =>
  `/interview?${new URLSearchParams({ return: sessionId, voice, ...(pointsFrom && { points: pointsFrom }) })}#openai-key`;

export type KeyProblem = "rejected" | "missing" | null;

/** Why OpenAI couldn't be used, when it is the key: our API answers 424 to a rejected one. */
export function keyProblem(error: unknown): KeyProblem {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 424) return "rejected";
  // 503 is also "busy" (it says when to retry): without a key here, it is the key.
  return error.status === 503 && !readOpenAIKey() ? "missing" : null;
}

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

/** Which sign-in an access token belongs to (its `session_id`): the same until sign-out, however often it is refreshed. */
export function signInOf(accessToken: string): string {
  const claims = accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(claims)).session_id;
}

/** The sign-in the key is kept for. */
export const readSignIn = (): string | null => sessionStorage.getItem(OWNER);

/** The sign-in there is now, or null once signed out: a key kept during another one is removed. */
export function keepOpenAIKeyFor(signIn: string | null): void {
  if (readSignIn() === signIn) return;
  sessionStorage.removeItem(STORAGE);
  if (signIn) sessionStorage.setItem(OWNER, signIn);
  else sessionStorage.removeItem(OWNER);
  changed();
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
/** The sign-in the key is for: what was typed during another one is stale. */
export const useKeySignIn = () => useSyncExternalStore(subscribe, readSignIn, () => null);
