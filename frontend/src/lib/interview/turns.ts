/** Turning Realtime conversation history into transcript turns for the backend. */

export type Speaker = "interviewer" | "candidate";

export interface Turn {
  id: string;
  speaker: Speaker;
  content: string;
}

/** The parts of a Realtime history item we read (a structural subset of `RealtimeItem`). */
export interface HistoryItem {
  itemId: string;
  type: string;
  role?: string;
  status?: string;
  content?: ReadonlyArray<{ type: string; text?: string | null; transcript?: string | null }>;
}

function itemText(item: HistoryItem): string {
  return (item.content ?? [])
    .map((part) => part.transcript ?? part.text ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Message extends Turn {
  /** Done being spoken and transcribed. */
  final: boolean;
}

function messages(history: readonly HistoryItem[]): Message[] {
  return history.flatMap((item) => {
    if (item.type !== "message" || (item.role !== "user" && item.role !== "assistant")) return [];
    const content = itemText(item);
    const speaker: Speaker = item.role === "user" ? "candidate" : "interviewer";
    // A candidate's transcript arrives after their audio item completes, so a
    // completed item without words is still pending. An interrupted
    // interviewer reply ends "incomplete" and is final.
    const final = item.status !== "in_progress" && (speaker === "interviewer" || content !== "");
    return [{ id: item.itemId, speaker, content, final }];
  });
}

/** Every spoken message with words so far, in order, for display. */
export function transcript(history: readonly HistoryItem[]): Message[] {
  return messages(history).filter((m) => m.content !== "");
}

/**
 * Turns to save next, in conversation order. Saving stops at the first turn
 * still being spoken or transcribed, so the stored transcript never goes out
 * of order. With `includeInProgress` (the interview is ending) everything
 * with words is returned.
 */
export function unsavedTurns(
  history: readonly HistoryItem[],
  saved: ReadonlySet<string>,
  { includeInProgress = false } = {},
): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages(history)) {
    if (saved.has(message.id)) continue;
    if (!message.final && !includeInProgress) break;
    if (message.content) turns.push({ id: message.id, speaker: message.speaker, content: message.content });
  }
  return turns;
}
