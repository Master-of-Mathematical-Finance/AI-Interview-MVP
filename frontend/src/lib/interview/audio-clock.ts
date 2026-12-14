/**
 * Which visit to a question a candidate turn belongs to.
 *
 * The server reports each turn's start in ms of the call's audio, a clock the
 * browser can only bound: the audio began no earlier than the media transport
 * could flow (the browser applied the server's answer), and no later than any report
 * allows (audio reported now was heard no later than now). `AudioClock` keeps
 * those bounds; a turn's start lies between them, on the browser's clock
 * (`performance.now()`), the one the screen moves on. `placeTurn` files a turn
 * whose bounds lie inside one visit there, and leaves one whose bounds cross a
 * move to the candidate. Nothing narrows the bounds by guesswork: a guess that
 * is wrong would file a turn under the wrong question without asking.
 */

/** How much later than its estimate a turn may lie (ms): timers and event dispatch on the browser's side. */
const DISPATCH_SLACK_MS = 50;
/**
 * The audio the server keeps before detected speech, when the session doesn't
 * set it (ms): the Realtime API's default `prefix_padding_ms`. A reported
 * speech start includes that padding, so speech itself may begin this much later.
 */
export const DEFAULT_SPEECH_PADDING_MS = 300;

/** How much audio before detected speech a turn's reported start includes, for this turn detection. */
export function speechPaddingMs(turnDetection?: { prefix_padding_ms?: number } | null): number {
  return turnDetection?.prefix_padding_ms ?? DEFAULT_SPEECH_PADDING_MS;
}

/** Where a turn may have begun on the browser's clock: from `from` to `to`, at `at` at the latest the reports allow. */
export interface Span {
  from: number;
  at: number;
  to: number;
}

/**
 * The call's audio clock (ms since its audio began, as the server reports
 * turns) mapped onto the browser's (`performance.now()`), as two bounds on when
 * the audio began. Both are proved, never estimated: no later than
 * `now - audioMs` for any report that arrived at `now`, and no earlier than a
 * time read before any audio could flow (when connecting began, or when the
 * browser was about to apply the server's answer, before which it has no one
 * to send audio to). The connection being up proves nothing: its data channel
 * can open before the server has the first microphone packet. No allowance for
 * a late event or a late report is assumed.
 */
export class AudioClock {
  // No later bound until a report: every turn comes with one (`report` before `span`).
  private bound = Infinity;
  private floor: number;

  /** `earliest`: read before any audio could flow (when connecting began). */
  constructor(earliest: number) {
    this.floor = earliest;
  }

  /** The server reported audio at `audioMs`, and the report arrived at `now`. */
  report(now: number, audioMs: number) {
    this.bound = Math.min(this.bound, now - audioMs);
  }

  /** Read at `at`, before the browser applied the server's answer: no audio flowed before. */
  answered(at: number) {
    this.floor = Math.max(this.floor, at);
  }

  /**
   * Where speech the server reported without a place in the audio may have
   * begun: after the audio began and after `after` (the previous turn's
   * earliest start: turns follow one another), and before the report arrived
   * at `now`.
   */
  untimedSpan(now: number, after = -Infinity): Span {
    return { from: Math.max(Math.min(this.floor, this.bound), after), at: now, to: now };
  }

  /** The latest the call's audio can have begun, on the browser's clock. */
  epoch(): number {
    return this.bound;
  }

  /**
   * Where speech reported at `audioMs` may have begun on the browser's clock.
   * `paddingMs`: audio the report keeps before the speech itself (the speech
   * began up to that much later than the reported start). `receivedAt`: when
   * the report arrived. The server had detected the speech by then, so it began
   * no later, whatever the padding and slack allow: a question put on screen
   * after it can't be where the speech began.
   */
  span(audioMs: number, paddingMs = 0, receivedAt = Infinity): Span {
    const at = this.bound + audioMs;
    return {
      from: Math.min(this.floor, this.bound) + audioMs,
      at,
      to: Math.max(at, Math.min(at + paddingMs + DISPATCH_SLACK_MS, receivedAt)),
    };
  }
}

/** Where a turn goes: the visit it belongs to, or the visits it could belong to. */
export interface Placement {
  visit: number;
  /** Its span crosses a move: it could belong to any of `visits`. */
  ambiguous: boolean;
  /** Every visit the turn could belong to, in order: just `visit`, unless it is ambiguous. */
  visits: number[];
}

/**
 * Places a turn among visits (`starts`: when each was asked to go on screen, in
 * order; `shownBy`: when each was surely on screen, `Infinity` while it isn't
 * yet; a move is uncertain between the two). A span inside one visit places
 * the turn there. A span that crosses a move, or its uncertain stretch, is
 * ambiguous: the turn goes to the visit that holds most of its span, the
 * likeliest place for its start, and the caller asks the candidate (`visits`
 * lists the ones it could be).
 */
export function placeTurn(span: Span, starts: readonly number[], shownBy: readonly number[] = starts): Placement {
  const visitAt = (t: number, times: readonly number[]) => {
    let k = 0;
    while (k + 1 < times.length && times[k + 1] <= t) k++;
    return k;
  };
  // The earliest visit the speech can have begun in is the last one surely on
  // screen by the span's start; the latest, the last one asked for by its end.
  const first = visitAt(span.from, shownBy);
  const last = Math.max(first, visitAt(span.to, starts));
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
  return { visit, ambiguous: first !== last, visits };
}
