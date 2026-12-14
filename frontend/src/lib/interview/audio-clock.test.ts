import { describe, expect, it } from "vitest";

import { AudioClock, DEFAULT_SPEECH_PADDING_MS, placeTurn, speechPaddingMs } from "./audio-clock";

describe("AudioClock", () => {
  it("bounds when the audio began: no later than any report allows, no earlier than connecting began", () => {
    const clock = new AudioClock(500); // connecting began at 500
    clock.report(1300, 400); // the audio began at 900 at the latest
    expect(clock.epoch()).toBe(900);
    clock.report(5000, 3000); // a later report that allows less doesn't widen it
    expect(clock.epoch()).toBe(900);
    expect(clock.span(4000)).toEqual({ from: 4500, at: 4900, to: 4950 });
  });

  it("takes the moment before the answer was applied as the earliest the audio can have begun", () => {
    const clock = new AudioClock(500);
    clock.answered(870); // no audio could flow before the browser had the answer
    clock.report(1300, 400);
    expect(clock.span(4000)).toEqual({ from: 4870, at: 4900, to: 4950 });
    clock.answered(400); // an earlier time proves less: the bound stays
    expect(clock.span(4000).from).toBe(4870);
  });

  it("reaches later by the server's speech padding: the reported start includes audio before the speech", () => {
    const clock = new AudioClock(795);
    clock.report(805 + 4100, 4100); // the audio began by 805
    expect(clock.span(4100, 300)).toEqual({ from: 4895, at: 4905, to: 5255 });
    // Reported at 5000: the speech began by then, whatever the padding allows.
    expect(clock.span(4100, 300, 5000)).toEqual({ from: 4895, at: 4905, to: 5000 });
    expect(clock.untimedSpan(5000).to).toBe(5000);
    expect(speechPaddingMs({ prefix_padding_ms: 500 })).toBe(500);
    expect(speechPaddingMs({})).toBe(DEFAULT_SPEECH_PADDING_MS);
    expect(speechPaddingMs(null)).toBe(DEFAULT_SPEECH_PADDING_MS);
  });

  it("is never narrowed by guesswork: however late speech is reported, its true start lies in its span", () => {
    // Connecting began at 0 and the audio at 0, with no answer time; every
    // report arrives 2 s late (the reviewer's case: a 2 s estimate of the epoch).
    const late = new AudioClock(0);
    late.report(2000 + 4500, 4500);
    expect(late.span(4500).from).toBeLessThanOrEqual(4500);
    expect(late.span(4500).to).toBeGreaterThanOrEqual(4500);
    // The audio began at 860, the answer was applied at 850; reports arrive 300 ms to 3 s late.
    const clock = new AudioClock(700);
    clock.answered(850);
    for (const [audioMs, delay] of [
      [1000, 3000],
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

describe("AudioClock, with a connection up before the audio", () => {
  it("takes no bound from the connection: only reports bound the audio's start", () => {
    // Connecting began at 700, the data channel opened at 1000, the microphone's audio began at 1500.
    const clock = new AudioClock(700);
    clock.report(5400, 3600); // speech at 3600 ms of audio (5100), reported at 5400
    const span = clock.span(3600, 300);
    expect(span.from).toBeLessThanOrEqual(5100);
    expect(span.to).toBeGreaterThanOrEqual(5100);
    expect(span.to).toBe(1800 + 3600 + 300 + 50);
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

  it("a move asked for but not yet on screen is uncertain until it is", () => {
    // Visit 1 was asked for at 5000 and shown at 5400; visit 2 not shown yet.
    const shownBy = [0, 5400, Infinity];
    expect(placeTurn({ from: 5100, at: 5200, to: 5300 }, starts, shownBy)).toMatchObject({
      ambiguous: true,
      visits: [0, 1],
    });
    expect(placeTurn({ from: 5500, at: 5600, to: 5700 }, starts, shownBy)).toMatchObject({
      ambiguous: false,
      visits: [1],
    });
    expect(placeTurn({ from: 9100, at: 9200, to: 9300 }, starts, shownBy)).toMatchObject({
      ambiguous: true,
      visits: [1, 2],
    });
  });
});
