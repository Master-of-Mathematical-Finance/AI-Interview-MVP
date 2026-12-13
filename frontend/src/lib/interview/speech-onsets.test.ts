import { describe, expect, it } from "vitest";

import { AudioClock, OnsetDetector, placeTurn } from "./speech-onsets";

describe("OnsetDetector", () => {
  it("reports speech that rises after a quiet spell, once, at the reading where it rose", () => {
    const d = new OnsetDetector();
    expect(d.sample(0, 0)).toBeUndefined(); // quiet from 0
    expect(d.sample(0.1, 300)).toBe(300); // speech after 300 ms of quiet
    expect(d.sample(0.1, 320)).toBeUndefined(); // the same speech
    expect(d.sample(0.01, 340)).toBeUndefined(); // between the thresholds: still speaking
    expect(d.sample(0, 360)).toBeUndefined(); // stops
    expect(d.sample(0.1, 400)).toBeUndefined(); // a short pause: the same utterance
    expect(d.sample(0, 420)).toBeUndefined();
    expect(d.sample(0.1, 700)).toBe(700); // a new utterance
  });

  it("doesn't take speech already under way when metering starts, or after a pause in readings, for an onset", () => {
    const d = new OnsetDetector();
    expect(d.sample(0.1, 0)).toBeUndefined(); // already talking
    expect(d.sample(0, 100)).toBeUndefined();
    expect(d.sample(0.1, 400)).toBe(400);
    d.pause(); // the page was hidden
    expect(d.sample(0.1, 2000)).toBeUndefined();
    expect(d.sample(0, 2100)).toBeUndefined();
    expect(d.sample(0.1, 2400)).toBe(2400);
  });
});

describe("AudioClock", () => {
  it("is an upper bound until an onset calibrates it, then the median offset", () => {
    const clock = new AudioClock(1000); // connected at 1000
    expect(clock.calibrated).toBe(false);
    clock.report(1300, 400); // the audio began at 900 at the latest
    expect(clock.epoch()).toBe(900);
    expect(clock.span(4000)).toEqual({ from: 3900, at: 4900, to: 4950 }); // may have begun up to 1 s earlier
    clock.learn(1600, 800); // heard at 1600: the audio began at 800
    clock.learn(2610, 1800);
    clock.learn(3900, 3000); // an outlier
    expect(clock.calibrated).toBe(true);
    expect(clock.epoch()).toBe(810);
    expect(clock.span(4000)).toEqual({ from: 4750, at: 4810, to: 4870 });
  });
});

describe("placeTurn", () => {
  const starts = [0, 5000, 9000]; // three visits

  it("takes the onset nearest the estimate and files the turn by it", () => {
    expect(placeTurn([3000, 5040, 5120, 6000], { from: 4100, at: 5100, to: 5150 }, starts)).toEqual({
      visit: 1,
      onset: 5120,
      unique: false, // two onsets in the span: not a clean measurement
      ambiguous: false,
    });
  });

  it("files by the onset when the estimate alone would cross a move", () => {
    const placed = placeTurn([4950], { from: 4050, at: 5050, to: 5100 }, starts);
    expect(placed).toEqual({ visit: 0, onset: 4950, unique: true, ambiguous: false });
  });

  it("with no onset, files a span that crosses a move under the earlier visit, as ambiguous", () => {
    expect(placeTurn([], { from: 4950, at: 5010, to: 5070 }, starts)).toEqual({
      visit: 0,
      onset: undefined,
      unique: false,
      ambiguous: true,
    });
    expect(placeTurn([], { from: 5040, at: 5100, to: 5160 }, starts)).toEqual({
      visit: 1,
      onset: undefined,
      unique: false,
      ambiguous: false,
    });
  });

  it("with onsets on both sides of a move, files the turn under the earlier visit, as ambiguous", () => {
    const placed = placeTurn([4980, 5020], { from: 4950, at: 5015, to: 5075 }, starts);
    expect(placed).toEqual({ visit: 0, onset: 5020, unique: false, ambiguous: true });
  });
});
