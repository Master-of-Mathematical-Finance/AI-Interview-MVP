/**
 * Which visit to a question a candidate turn belongs to.
 *
 * The server reports each turn's start in ms of the call's audio, a clock the
 * browser can only bound: the audio began no earlier than the media transport
 * connected (nothing reached the server before), and no later than any report
 * allows (audio reported now was heard no later than now). `AudioClock` keeps
 * those bounds; a turn's start lies between them, on the browser's clock
 * (`performance.now()`), the one the screen moves on. `placeTurn` files a turn
 * whose bounds lie inside one visit there, and leaves one whose bounds cross a
 * move to the candidate. Nothing narrows the bounds by guesswork: a guess that
 * is wrong would file a turn under the wrong question without asking.
 */

/** Without the transport's connection: how much earlier than its estimate speech may have begun (ms). */
const UNKNOWN_START_SLACK_MS = 1_000;
/** How much earlier than the transport's "connected" event the first audio may have been sent (ms): the event is dispatched a little late. */
const CONNECTED_EVENT_LAG_MS = 50;
/** How much later than its estimate a turn may lie (ms): timers and event dispatch on the browser's side. */
const DISPATCH_SLACK_MS = 50;

/** Where a turn may have begun on the browser's clock: from `from` to `to`, at `at` at the latest the reports allow. */
export interface Span {
  from: number;
  at: number;
  to: number;
}

/**
 * The call's audio clock (ms since its audio began, as the server reports
 * turns) mapped onto the browser's (`performance.now()`), as two bounds on when
 * the audio began: no later than `now - audioMs` for every report that arrived
 * at `now`, and no earlier than the transport connected.
 */
export class AudioClock {
  private bound: number;
  private floor?: number;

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

  /** The latest the call's audio can have begun, on the browser's clock. */
  epoch(): number {
    return this.bound;
  }

  /** Where speech reported at `audioMs` may have begun on the browser's clock. */
  span(audioMs: number): Span {
    const at = this.bound + audioMs;
    const earliest = this.floor === undefined ? this.bound - UNKNOWN_START_SLACK_MS : Math.min(this.floor, this.bound);
    return { from: earliest + audioMs, at, to: at + DISPATCH_SLACK_MS };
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
 * Places a turn among visits (`starts`: when each went on screen, in order).
 * A span inside one visit places the turn there. A span that crosses a move
 * is ambiguous: the turn goes to the visit that holds most of its span, the
 * likeliest place for its start, and the caller asks the candidate (`visits`
 * lists the ones it could be).
 */
export function placeTurn(span: Span, starts: readonly number[]): Placement {
  const visitAt = (t: number) => {
    let k = 0;
    while (k + 1 < starts.length && starts[k + 1] <= t) k++;
    return k;
  };
  const first = visitAt(span.from);
  const last = visitAt(span.to);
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
