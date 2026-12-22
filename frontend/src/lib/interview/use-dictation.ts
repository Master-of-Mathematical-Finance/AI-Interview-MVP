"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Live captions from the browser's own speech recognition (Chrome, Edge,
 * Safari). The browser may send the audio to its vendor's speech service
 * (Chrome uses Google's); our API and OpenAI only ever get the finished text.
 */

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

export interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}

export interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  start(): void;
  stop(): void;
}

export type RecognitionConstructor = new () => Recognition;

/** The browser's SpeechRecognition, or null where there is none. */
export function browserRecognition(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Errors that stop dictation: the microphone can't be used at all, or (`network`)
 * the browser has recognition but can't reach its speech service, as in Chromium
 * and Brave, where every restart fails the same way.
 */
const FATAL = new Set(["not-allowed", "service-not-allowed", "audio-capture", "network"]);

export interface Dictation {
  supported: boolean;
  listening: boolean;
  /** Speech is being heard, before any words of it have come back too. */
  speaking: boolean;
  finalText: string;
  interim: string;
  /** Starts, going on from the words there are. */
  start(): void;
  /** Stops, keeps whatever was still being transcribed, and returns the whole text. */
  stop(): Promise<string>;
  /** Starts over, from the words in `carried` (said earlier), if any. */
  reset(carried?: string): void;
}

const carriedOver = (words: string) => (words.trim() ? `${words.trim()} ` : "");

/** `carried` is what was said before it begins. `onFatalError` gets the error and what was dictated so far, which is kept. */
export function useDictation(
  Ctor: RecognitionConstructor | null,
  onFatalError: (error: string, dictated: string) => void,
  carried = "",
): Dictation {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [finalText, setFinalText] = useState(() => carriedOver(carried));
  const [interim, setInterim] = useState("");
  const rec = useRef<Recognition | null>(null);
  const wanted = useRef(false);
  const interimRef = useRef("");
  const finalRef = useRef(finalText);
  const onFatal = useRef(onFatalError);
  useEffect(() => {
    onFatal.current = onFatalError;
  });

  const appendFinal = useCallback((text: string) => {
    finalRef.current += text;
    setFinalText(finalRef.current);
  }, []);

  const keepInterim = useCallback(() => {
    const rest = interimRef.current.trim();
    interimRef.current = "";
    setInterim("");
    if (rest) appendFinal(`${rest} `);
  }, [appendFinal]);

  const reset = useCallback((words = "") => {
    // Stopped already: a phrase it still reports belongs to what came before.
    if (rec.current) rec.current.onresult = null;
    interimRef.current = "";
    finalRef.current = carriedOver(words);
    setFinalText(finalRef.current);
    setInterim("");
  }, []);

  const start = useCallback(() => {
    if (!Ctor || wanted.current) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "en-US";
    r.onspeechstart = () => setSpeaking(true);
    r.onspeechend = () => setSpeaking(false);
    r.onresult = (event) => {
      let live = "";
      let done = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) done += `${result[0].transcript.trim()} `;
        else live += result[0].transcript;
      }
      if (done) appendFinal(done);
      // A finished phrase: some browsers say speech ended only when recognition does.
      if (done && !live) setSpeaking(false);
      interimRef.current = live;
      setInterim(live);
    };
    r.onerror = (event) => {
      // Muted or submitted meanwhile: dictation is ending anyway, with its words kept (`stop`).
      if (!FATAL.has(event.error) || !wanted.current || rec.current !== r) return;
      // Its end may come after Unmute has started another: it must not restart beside that one.
      r.onend = null;
      r.onresult = null;
      wanted.current = false;
      setListening(false);
      keepInterim();
      onFatal.current(event.error, finalRef.current);
    };
    // Browsers end recognition after a pause; keep going until muted.
    r.onend = () => {
      // The page was hidden and shown again, and Unmute has started another.
      if (rec.current !== r) return;
      setSpeaking(false);
      if (!wanted.current) return;
      try {
        r.start();
      } catch {
        // Already started.
      }
    };
    rec.current = r;
    wanted.current = true;
    setSpeaking(false);
    setListening(true);
    try {
      r.start();
    } catch {
      // Already started.
    }
  }, [Ctor, appendFinal, keepInterim]);

  const stop = useCallback(() => {
    const r = rec.current;
    if (!r || !wanted.current) return Promise.resolve(finalRef.current.trim());
    wanted.current = false;
    setListening(false);
    return new Promise<string>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        keepInterim();
        resolve(finalRef.current.trim());
      };
      r.onend = finish;
      try {
        r.stop();
      } catch {
        finish();
      }
      setTimeout(finish, 1500);
    });
  }, [keepInterim]);

  useEffect(
    () => () => {
      // Hidden, the screen keeps its state: what was heard stays, and Unmute starts again.
      wanted.current = false;
      setListening(false);
      keepInterim();
      if (!rec.current) return;
      rec.current.onresult = null;
      try {
        rec.current.stop();
      } catch {
        // Not started.
      }
    },
    [keepInterim],
  );

  return {
    supported: Boolean(Ctor),
    listening,
    speaking: listening && speaking,
    finalText,
    interim,
    start,
    stop,
    reset,
  };
}
