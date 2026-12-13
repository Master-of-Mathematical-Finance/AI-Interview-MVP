import { describe, expect, it } from "vitest";

import { AudioClock, placeTurn } from "./audio-clock";

describe("AudioClock", () => {
  it("bounds when the audio began: no later than any report allows", () => {
    const clock = new AudioClock(1000); // connected at 1000
    clock.report(1300, 400); // the audio began at 900 at the latest
    expect(clock.epoch()).toBe(900);
    clock.report(5000, 3000); // a later report that allows less doesn't widen it
    expect(clock.epoch()).toBe(900);
    expect(clock.span(4000)).toEqual({ from: 3900, at: 4900, to: 4950 }); // may have begun up to 1 s earlier
  });

  it("takes the transport's connection as the earliest the audio can have begun", () => {
    const clock = new AudioClock(1000);
    clock.connected(870); // audio can't have reached the server before 870 (less the event's lag)
    clock.report(1300, 400);
    expect(clock.span(4000)).toEqual({ from: 4820, at: 4900, to: 4950 });
  });

  it("is never narrowed by guesswork: however speech is reported, its true start lies in its span", () => {
    // The audio in fact began at 860; each report arrives 300-500 ms after the speech it reports.
    const clock = new AudioClock(1000);
    clock.connected(870);
    for (const [audioMs, delay] of [
      [1000, 400],
      [2000, 300],
      [3000, 500],
    ]) {
      clock.report(860 + audioMs + delay, audioMs);
      const span = clock.span(audioMs);
      expect(span.from).toBeLessThanOrEqual(860 + audioMs);
      expect(span.to).toBeGreaterThanOrEqual(860 + audioMs);
    }
  });
});

describe("placeTurn", () => {
  const starts = [0, 5000, 9000]; // three visits

  it("files a turn whose span lies inside one visit there", () => {
    expect(placeTurn({ from: 5600, at: 6100, to: 6150 }, starts)).toEqual({ visit: 1, ambiguous: false, visits: [1] });
    expect(placeTurn({ from: 100, at: 600, to: 4999 }, starts)).toEqual({ visit: 0, ambiguous: false, visits: [0] });
  });

  it("a span that crosses a move is ambiguous between the visits it touches", () => {
    expect(placeTurn({ from: 4950, at: 5010, to: 5070 }, starts)).toEqual({
      visit: 1, // 70 ms after the move, 50 before
      ambiguous: true,
      visits: [0, 1],
    });
    expect(placeTurn({ from: 4900, at: 4990, to: 5040 }, starts)).toEqual({
      visit: 0, // 100 ms before, 40 after
      ambiguous: true,
      visits: [0, 1],
    });
    expect(placeTurn({ from: 4000, at: 9000, to: 9050 }, starts)).toMatchObject({ ambiguous: true, visits: [0, 1, 2] });
  });
});
