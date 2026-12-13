/**
 * When the candidate starts speaking, on the browser's own clock.
 *
 * The server reports each turn's start in ms of the call's audio, a clock the
 * browser can only estimate (from when reports arrive), so a turn that began
 * just before the candidate moved on can look as if it began just after. A
 * level meter on the microphone gives the onset on `performance.now()`, the
 * clock the screen moves on. The matches calibrate the audio clock
 * (`AudioClock`), and each turn is filed by its onset (`placeTurn`).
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

/** Before any onset has calibrated the audio clock, and with no lower bound: how much earlier than its estimate speech may have begun (ms). */
const UNCALIBRATED_SLACK_MS = 1_000;
/** How much earlier than the transport's "connected" event the first audio may have been sent (ms): the event is dispatched a little late. */
const CONNECTED_EVENT_LAG_MS = 50;
/** Once calibrated: how far either side of its estimate a turn's onset may lie (ms). */
const CALIBRATED_SLACK_MS = 60;
/** How late the meter may hear an onset after the speech began (ms). */
const METER_LAG_MS = 50;
/** How long before the meter's onset the speech may have begun: its lag plus one reading (ms). */
const ONSET_UNCERTAINTY_MS = METER_LAG_MS + METER_INTERVAL_MS;
/** Calibration samples kept (the latest ones). */
const SAMPLES_KEPT = 15;
/**
 * How many matches must agree before the clock counts as calibrated. One match
 * alone may be false: the meter can miss a turn's start and catch a cough just
 * after it, and a clock set by that would file later turns by a wrong, tight span.
 */
const AGREEING_SAMPLES = 3;
/** How far apart (ms) matches that agree may lie: the meter's interval plus its lag. */
const AGREE_MS = ONSET_UNCERTAINTY_MS;

/** Where a turn may have begun on the browser's clock: from `from` to `to`, most likely at `at`. */
export interface Span {
  from: number;
  at: number;
  to: number;
}

/**
 * The call's audio clock (ms since its audio began, as the server reports
 * turns) mapped onto the browser's (`performance.now()`). Until the meter has
 * matched a turn, it is known only as an upper bound: audio reported now was
 * heard no later than now, so the audio began no later than now - audioMs, and
 * a turn began no later than its estimate. No audio reached the server before
 * the media transport connected, so the audio began no earlier than that
 * (`connected`): between the two bounds lies the true start. Each turn matched
 * to exactly one local onset is a measurement of the offset. Once several of
 * them agree (`AGREEING_SAMPLES` within `AGREE_MS`), their median calibrates the
 * clock to within the meter's resolution; until then the wide bounds stand, so
 * one false match can't narrow them onto the wrong side of a move.
 */
export class AudioClock {
  private bound: number;
  private floor?: number;
  private samples: number[] = [];

  /** `start`: when the call connected (its audio began then or earlier). */
  constructor(start: number) {
    this.bound = start;
  }

  /** The server reported audio at `audioMs`, and the report arrived at `now`. */
  report(now: number, audioMs: number) {
    this.bound = Math.min(this.bound, now - audioMs);
  }

  /** The media transport connected at `at`: the audio began no earlier. */
  connected(at: number) {
    this.floor = at - CONNECTED_EVENT_LAG_MS;
  }

  /** A turn that began at `audioMs` was heard locally at `onset`. */
  learn(onset: number, audioMs: number) {
    this.samples = [...this.samples.slice(1 - SAMPLES_KEPT), onset - audioMs];
  }

  /** The largest set of measurements that agree, if it is large enough to trust. */
  private agreeing(): number[] {
    const sorted = [...this.samples].sort((a, b) => a - b);
    let best: number[] = [];
    for (let i = 0; i < sorted.length; i++) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1] - sorted[i] <= AGREE_MS) j++;
      if (j - i + 1 > best.length) best = sorted.slice(i, j + 1);
    }
    return best.length >= AGREEING_SAMPLES ? best : [];
  }

  get calibrated(): boolean {
    return this.agreeing().length > 0;
  }

  /** When the call's audio began, on the browser's clock (best estimate). */
  epoch(): number {
    const agreed = this.agreeing();
    if (!agreed.length) return this.bound;
    const mid = agreed.length >> 1;
    return agreed.length % 2 ? agreed[mid] : (agreed[mid - 1] + agreed[mid]) / 2;
  }

  /**
   * Where speech reported at `audioMs` may have begun on the browser's clock.
   * Calibrated, the clock follows the meter, which hears speech only after it
   * began (by up to `ONSET_UNCERTAINTY_MS`): matches that are all late agree on
   * a late clock, so the turn may have begun that much earlier than its estimate.
   */
  span(audioMs: number): Span {
    const at = this.epoch() + audioMs;
    if (this.calibrated) {
      return { from: at - CALIBRATED_SLACK_MS - ONSET_UNCERTAINTY_MS, at, to: at + CALIBRATED_SLACK_MS };
    }
    const earliest = this.floor === undefined ? this.bound - UNCALIBRATED_SLACK_MS : Math.min(this.floor, this.bound);
    return { from: earliest + audioMs, at, to: at + METER_LAG_MS };
  }
}

/** Where a turn goes: the visit it belongs to, and the local onset it used (if any). */
export interface Placement {
  visit: number;
  onset?: number;
  /** The onset was the only one in the span: a clean measurement of the audio clock. */
  unique: boolean;
  /** Nothing settles the turn's start, and its span crosses a move: it could belong to any of `visits`. */
  ambiguous: boolean;
  /** Every visit the turn could belong to, in order: just `visit`, unless it is ambiguous. */
  visits: number[];
}

/**
 * Places a turn among visits (`starts`: when each went on screen, in order).
 * A local onset in the turn's span decides: the turn began at the first one
 * (a later one is the same turn going on after a pause, or other speech the
 * server merged into it). With no onset, the turn goes to the visit that holds
 * most of its span, the likeliest place for its start; a span that crosses a
 * move is then ambiguous: nothing heard settles which visit it began in, so
 * the caller asks the candidate (`visits` lists the ones it could be).
 *
 * Before the clock is calibrated a span is wide, so an onset in it may not be
 * the turn's own (the meter can miss the turn's start and catch a cough just
 * after a move): then a span that crosses a move is ambiguous whatever onsets
 * it holds. Calibrated, the span is tight and its onset decides.
 */
export function placeTurn(
  onsets: readonly number[],
  span: Span,
  starts: readonly number[],
  { calibrated = true }: { calibrated?: boolean } = {},
): Placement {
  const visitAt = (t: number) => {
    let k = 0;
    while (k + 1 < starts.length && starts[k + 1] <= t) k++;
    return k;
  };
  const first = visitAt(span.from);
  const last = visitAt(span.to);
  const inside = onsets.filter((o) => o >= span.from && o <= span.to).sort((a, b) => a - b);
  if (inside.length && (calibrated || first === last)) {
    const onset = inside[0];
    // The meter hears speech up to its lag plus one reading after it began (and
    // not before the span starts): if that window holds a move, the onset alone
    // can't say which side the turn began on, and the candidate does.
    const from = visitAt(Math.max(span.from, onset - ONSET_UNCERTAINTY_MS));
    const visit = visitAt(onset);
    const visits = Array.from({ length: visit - from + 1 }, (_, i) => from + i);
    return { visit, onset, unique: inside.length === 1, ambiguous: visits.length > 1, visits };
  }
  // How much of the span each visit holds; ties go to the earlier visit.
  let visit = first;
  let most = -1;
  for (let k = first; k <= last; k++) {
    const held = Math.min(span.to, starts[k + 1] ?? Infinity) - Math.max(span.from, starts[k]);
    if (held > most) {
      most = held;
      visit = k;
    }
  }
  const visits = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return { visit, onset: undefined, unique: false, ambiguous: first !== last, visits };
}
