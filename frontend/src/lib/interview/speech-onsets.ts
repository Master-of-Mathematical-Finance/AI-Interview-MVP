/**
 * When the candidate starts speaking, on the browser's own clock.
 *
 * The server reports each turn's start in ms of the call's audio, a clock the
 * browser can only estimate (from when reports arrive), so a turn that began
 * just before the candidate moved on can look as if it began just after. A
 * level meter on the microphone gives the onset on `performance.now()`, the
 * clock the screen moves on: each server turn is matched to the local onset
 * nearest its estimate, and filed by that.
 */

/** Microphone level (RMS of samples in -1..1) above which speech starts, and below which it stops. */
const SPEECH_ON = 0.015;
const SPEECH_OFF = 0.008;
/** Quiet this long (ms) before a rise counts as a new onset, not a pause within one. */
const QUIET_MS = 200;
/** How often the meter reads the microphone (ms). */
const METER_INTERVAL_MS = 20;

/** Tells speech onsets from a stream of microphone levels. */
export class OnsetDetector {
  // It starts as if paused: the candidate may already be talking when metering
  // begins, and that isn't an onset it saw.
  private speaking = true;
  private quietSince: number | null = null;

  /**
   * The readings stop being reliable (the page is hidden): no onset is reported
   * until the microphone has been quiet again for `QUIET_MS` of reliable readings.
   */
  pause() {
    this.speaking = true;
    this.quietSince = null;
  }

  /** Feeds one level reading taken at `at`; returns `at` if speech starts there. */
  sample(level: number, at: number): number | undefined {
    if (this.speaking) {
      if (level < SPEECH_OFF) {
        this.speaking = false;
        this.quietSince = at;
      }
      return undefined;
    }
    if (level < SPEECH_ON) return undefined;
    this.speaking = true;
    const quietFor = this.quietSince === null ? 0 : at - this.quietSince;
    this.quietSince = null;
    return quietFor >= QUIET_MS ? at : undefined;
  }
}

/**
 * Meters a microphone track and reports each speech onset (performance.now()).
 * Only while the page is visible: a hidden page's timers are slowed, so its
 * readings can't place an onset precisely. Returns a function that stops it.
 */
export function watchSpeech(track: MediaStreamTrack, onOnset: (at: number) => void): () => void {
  const Context = globalThis.AudioContext;
  if (typeof Context !== "function" || typeof MediaStream !== "function") return () => {};
  const context = new Context();
  const source = context.createMediaStreamSource(new MediaStream([track]));
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const detector = new OnsetDetector();
  const timer = setInterval(() => {
    const at = performance.now();
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      detector.pause();
      return;
    }
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const onset = detector.sample(Math.sqrt(sum / samples.length), at);
    if (onset !== undefined) onOnset(onset);
  }, METER_INTERVAL_MS);
  return () => {
    clearInterval(timer);
    source.disconnect();
    void context.close();
  };
}

/** The onset nearest `estimate`, if one lies within `withinMs` of it. */
export function nearestOnset(onsets: readonly number[], estimate: number, withinMs: number): number | undefined {
  let best: number | undefined;
  for (const onset of onsets) {
    const off = Math.abs(onset - estimate);
    if (off <= withinMs && (best === undefined || off < Math.abs(best - estimate))) best = onset;
  }
  return best;
}
