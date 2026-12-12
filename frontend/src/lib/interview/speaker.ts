/**
 * Plays the interviewer's voice: the API's spoken audio, or the browser's own
 * voice when the server can't speak (no key configured, or offline).
 */
export interface Speaker {
  /** Resolves when the clip ends or is stopped. */
  play(audio: Blob): Promise<void>;
  /** The browser's voice; resolves at once where there is none. */
  say(text: string): Promise<void>;
  stop(): void;
}

export function browserSpeaker(): Speaker {
  let current: HTMLAudioElement | null = null;
  let release: (() => void) | null = null;

  const stop = () => {
    window.speechSynthesis?.cancel();
    if (current) {
      current.pause();
      current = null;
    }
    release?.();
    release = null;
  };

  return {
    stop,
    play(audio) {
      stop();
      const url = URL.createObjectURL(audio);
      const el = new Audio(url);
      current = el;
      return new Promise<void>((resolve) => {
        const done = () => {
          URL.revokeObjectURL(url);
          if (current === el) current = null;
          resolve();
        };
        release = done;
        el.onended = done;
        el.onerror = done;
        el.play().catch(done);
      });
    },
    say(text) {
      stop();
      const synth = window.speechSynthesis;
      if (!synth || typeof SpeechSynthesisUtterance === "undefined") return Promise.resolve();
      const voice = synth
        .getVoices()
        .find(
          (v) =>
            /^en(-|_|$)/i.test(v.lang) &&
            /natural|neural|google uk english|daniel|samantha|aria|jenny/i.test(v.name),
        );
      // Chrome cuts off long utterances, so speak sentence by sentence.
      const parts = text.match(/[^.!?]+[.!?]*/g) ?? [text];
      return new Promise<void>((resolve) => {
        let i = 0;
        let stopped = false;
        release = () => {
          stopped = true;
          resolve();
        };
        const next = () => {
          if (stopped || i >= parts.length) return resolve();
          const u = new SpeechSynthesisUtterance(parts[i++].trim());
          if (voice) u.voice = voice;
          u.onend = next;
          u.onerror = () => resolve();
          synth.speak(u);
        };
        next();
      });
    },
  };
}
