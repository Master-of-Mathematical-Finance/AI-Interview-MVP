import { useSyncExternalStore } from "react";

import { ApiError } from "@/lib/api";
import { DEFAULT_INTERVIEWER, type Interviewer } from "@/lib/interview/interviewers";
import type { Voice } from "@/lib/interview/api";

/**
 * The student's own OpenAI key. Our server keeps it, encrypted, and the browser
 * knows only its last four characters. Where the server isn't set up for that,
 * the key is kept for this browser tab only (`sessionStorage`), sent only to our
 * API, and cleared on sign-out.
 */

/** A key kept by our server. */
export interface SavedKey {
  last_four: string;
  saved_at: string;
  /** False when the server can't use it any more: the student enters it again. */
  usable: boolean;
}

export interface KeyStorage {
  /** Whether the server is set up to keep keys. */
  can_save: boolean;
  saved: SavedKey | null;
}

const STORAGE = "superday.openai-key";
const OWNER = "superday.openai-key-session";
/** Where the key is entered; saving one there goes back to this interview. */
export const keyHref = (sessionId: string, voice: Voice, interviewer: Interviewer, pointsFrom?: string) =>
  `/interview?${new URLSearchParams({
    return: sessionId,
    voice,
    ...(interviewer !== DEFAULT_INTERVIEWER && { interviewer }),
    ...(pointsFrom && { points: pointsFrom }),
  })}#openai-key`;

export type KeyProblem = "rejected" | "missing" | null;

/**
 * Why OpenAI couldn't be used, when it is the key: our API answers 424 to a rejected one.
 * The server may have deleted the key it kept since we last heard, so `ask` finds out.
 */
export async function keyProblem(error: unknown, ask: () => Promise<KeyStorage>): Promise<KeyProblem> {
  if (!(error instanceof ApiError) || (error.status !== 424 && error.status !== 503)) return null;
  if (readOpenAIKey()) return error.status === 424 ? "rejected" : null;
  const answered = askKeyStorage(ask).then(
    () => true,
    () => false,
  );
  if (error.status === 424) return "rejected";
  // 503 is also "busy" (it says when to retry): it is the key only once we know there is none.
  return (await answered) && !readKeyName() ? "missing" : null;
}

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** What the server said last about the key it keeps, during this sign-in; null until it has. */
let storage: KeyStorage | null = null;

export const readKeyStorage = () => storage;
export function setKeyStorage(next: KeyStorage | null): void {
  storage = next;
  // The key it keeps is the one used: none in the tab goes ahead of it, or stays behind.
  if (next?.saved?.usable) sessionStorage.removeItem(STORAGE);
  changed();
}

/** Orders what is asked, saved and deleted: an answer older than what is known is out of date. */
let clock = 0;
let known = 0;
/** The server keeps this key for the student now, or none any more. */
export function savedKeyIs(saved: SavedKey | null): void {
  known = ++clock;
  if (saved || storage) setKeyStorage({ can_save: true, ...storage, saved });
}

/** Nobody waits longer than this (ms) to hear what the server keeps. */
const ASK_FOR = 3_000;

/**
 * Asks the server what it keeps. `first` runs before an answer that is still up to date is
 * taken over. Rejects when the answer is late; it is taken over all the same once it comes.
 */
export function askKeyStorage(
  ask: () => Promise<KeyStorage>,
  first: (now: KeyStorage) => void = () => {},
): Promise<void> {
  const asked = ++clock;
  const answer = ask().then((now) => {
    if (asked < known) return;
    known = asked;
    first(now);
    setKeyStorage(now);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("No answer about the key")), ASK_FOR);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Tells the key our requests run on from any other, null when there is none. */
export const readKeyName = (): string | null =>
  readOpenAIKey() ?? (storage?.saved?.usable ? `saved ${storage.saved.saved_at}` : null);

/** The key kept for this tab. */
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
  storage = null;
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

export const useKeyStorage = () => useSyncExternalStore(subscribe, readKeyStorage, () => null);
export const useKeyName = () => useSyncExternalStore(subscribe, readKeyName, () => null);
export const useOpenAIKey = () => useSyncExternalStore(subscribe, readOpenAIKey, () => null);
/** The sign-in the key is for: what was typed during another one is stale. */
export const useKeySignIn = () => useSyncExternalStore(subscribe, readSignIn, () => null);
