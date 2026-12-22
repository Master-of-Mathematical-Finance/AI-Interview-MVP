"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { VOICES, voiceName, type Voice } from "@/lib/interview/voices";

/** Every voice with a short recording (`public/voices`), to listen to and choose from. */
export function VoiceSamples({
  voice,
  onChange,
  onClose,
}: {
  voice: Voice;
  onChange: (voice: Voice) => void;
  onClose: () => void;
}) {
  const [playing, setPlaying] = useState<Voice | null>(null);
  const [failed, setFailed] = useState<Voice | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(null);
  };
  // Closing the list, or leaving the page, ends the sample.
  useEffect(() => stop, []);

  const play = (sample: Voice) => {
    stop();
    setFailed(null);
    const mine = new Audio(`/voices/${sample}.mp3`);
    audio.current = mine;
    setPlaying(sample);
    const ended = (couldnt: boolean) => {
      if (audio.current !== mine) return; // stopped, or another plays now
      stop();
      if (couldnt) setFailed(sample);
    };
    mine.onended = () => ended(false);
    mine.onerror = () => ended(true);
    mine.play().catch(() => ended(true));
  };

  return (
    <Modal onClose={onClose} labelledBy="voices-title">
      <div className="voices">
        <h2 id="voices-title">Choose a voice</h2>
        <ul>
          {VOICES.map((v) => (
            <li key={v}>
              <label>
                <input type="radio" name="voice" checked={v === voice} onChange={() => onChange(v)} />
                {voiceName(v)}
              </label>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                aria-label={`${playing === v ? "Stop" : "Play"} ${voiceName(v)}`}
                onClick={() => (playing === v ? stop() : play(v))}
              >
                <Icon name={playing === v ? "stop" : "volume"} /> {playing === v ? "Stop" : "Play"}
              </button>
            </li>
          ))}
        </ul>
        <p className="voices__failed" role="status">
          {failed ? `Couldn't play ${voiceName(failed)}. Check your connection and try again.` : ""}
        </p>
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Use {voiceName(voice)}
        </button>
      </div>
    </Modal>
  );
}
