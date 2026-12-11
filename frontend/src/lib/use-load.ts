"use client";

import { useCallback, useEffect, useState } from "react";

export type Load<T> =
  | { state: "loading" }
  | { state: "error"; error: unknown }
  | { state: "ready"; data: T };

/**
 * Loads `load()` on mount and whenever `key` changes; `retry` reloads. A result
 * is shown only for the request that produced it, so a new request reads as
 * loading without resetting state inside the effect.
 */
export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [attempt, setAttempt] = useState(0);
  const request = `${key}#${attempt}`;
  const [settled, setSettled] = useState<{ request: string; result: Load<T> } | null>(null);

  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => !cancelled && setSettled({ request, result: { state: "ready", data } }),
      (error: unknown) => !cancelled && setSettled({ request, result: { state: "error", error } }),
    );
    return () => {
      cancelled = true;
    };
    // `load` is rebuilt each render; `request` is what should re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const result: Load<T> = settled?.request === request ? settled.result : { state: "loading" };
  return { result, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}
