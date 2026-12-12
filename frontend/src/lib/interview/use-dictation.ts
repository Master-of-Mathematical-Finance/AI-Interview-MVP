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

/** Errors that mean the microphone can't be used at all. */
const FATAL = new Set(["not-allowed", "service-not-allowed", "audio-capture"]);

export interface Dictation {
  supported: boolean;
  listening: boolean;
  finalText: string;
  interim: string;
  start(): void;
  /** Stops, keeps whatever was still being transcribed, and returns the whole text. */
  stop(): Promise<string>;
  reset(): void;
}

export function useDictation(
  Ctor: RecognitionConstructor | null,
  onFatalError: () => void,
): Dictation {
  const [listening, setListening] = useState(false);
  const [finalText, setFinalText] = useState("");
  const [interim, setInterim] = useState("");
  const rec = useRef<Recognition | null>(null);
  const wanted = useRef(false);
  const interimRef = useRef("");
  const finalRef = useRef("");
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

  const start = useCallback(() => {
    if (!Ctor || wanted.current) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "en-US";
    r.onresult = (event) => {
      let live = "";
      let done = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) done += `${result[0].transcript.trim()} `;
        else live += result[0].transcript;
      }
      if (done) appendFinal(done);
      interimRef.current = live;
      setInterim(live);
    };
    r.onerror = (event) => {
      if (!FATAL.has(event.error)) return;
      wanted.current = false;
      setListening(false);
      onFatal.current();
    };
    // Browsers end recognition after a pause; keep going until muted.
    r.onend = () => {
      if (!wanted.current) return;
      try {
        r.start();
      } catch {
        // Already started.
      }
    };
    rec.current = r;
    wanted.current = true;
    setListening(true);
    try {
      r.start();
    } catch {
      // Already started.
    }
  }, [Ctor, appendFinal]);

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

  const reset = useCallback(() => {
    interimRef.current = "";
    finalRef.current = "";
    setFinalText("");
    setInterim("");
  }, []);

  useEffect(
    () => () => {
      wanted.current = false;
      try {
        rec.current?.stop();
      } catch {
        // Not started.
      }
    },
    [],
  );

  return { supported: Boolean(Ctor), listening, finalText, interim, start, stop, reset };
}
