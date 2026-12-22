import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import type { Recognition, RecognitionEvent } from "@/lib/interview/use-dictation";

/** A stand-in for the browser's SpeechRecognition that tests can speak into. */
export class FakeRecognition implements Recognition {
  static last: FakeRecognition | null = null;
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: RecognitionEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onspeechend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  constructor() {
    FakeRecognition.last = this;
  }
  say(text: string, isFinal = true) {
    act(() => this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: text } }] }));
  }
}

/** The student unmutes in the read-aloud call and says it. */
export const answers = async (text: string) => {
  await userEvent.click(screen.getByRole("button", { name: /Unmute/ }));
  FakeRecognition.last!.say(text);
};

/** What the read-aloud call has heard of the answer, if anything. */
export const heard = () => screen.queryByLabelText("Your answer so far");
