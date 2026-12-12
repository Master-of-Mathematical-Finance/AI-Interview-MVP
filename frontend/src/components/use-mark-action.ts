"use client";

import { useCallback } from "react";

import { useToast } from "@/components/ui/toast";
import { confetti } from "@/lib/confetti";
import type { Bank, MarkKind } from "@/lib/use-bank";

const MESSAGES: Record<MarkKind, [on: string, off: string]> = {
  solved: ["Marked as solved", "Unmarked"],
  saved: ["Saved to your list", "Removed from saved"],
};

/**
 * Toggles a mark and tells the student what happened: a toast, plus confetti from
 * the button when a question is marked solved. A failed save is reverted and shown.
 */
export function useMarkAction(bank: Pick<Bank, "toggle">) {
  const toast = useToast();
  return useCallback(
    (questionId: string, kind: MarkKind, origin?: { x: number; y: number }) => {
      bank.toggle(questionId, kind).then(
        (on) => {
          toast(MESSAGES[kind][on ? 0 : 1], on ? "success" : "info");
          if (on && kind === "solved") confetti(origin ?? {});
        },
        () => toast("Couldn't save that. Check your connection and try again.", "error"),
      );
    },
    [bank, toast],
  );
}

/** Where confetti should start: the middle of the clicked button. */
export function originOf(element: Element | null): { x: number; y: number } | undefined {
  if (!element) return undefined;
  const r = element.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
