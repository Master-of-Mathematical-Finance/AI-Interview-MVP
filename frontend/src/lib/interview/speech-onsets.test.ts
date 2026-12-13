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
  it("is an upper bound until matching onsets agree, then their median offset", () => {
    const clock = new AudioClock(1000); // connected at 1000
    expect(clock.calibrated).toBe(false);
    clock.report(1300, 400); // the audio began at 900 at the latest
    expect(clock.epoch()).toBe(900);
    expect(clock.span(4000)).toEqual({ from: 3900, at: 4900, to: 4950 }); // may have begun up to 1 s earlier
    clock.learn(1600, 800); // heard at 1600: the audio began at 800
    clock.learn(2610, 1800);
    clock.learn(3900, 3000); // an outlier
    expect(clock.calibrated).toBe(false); // two agree: not yet enough
    expect(clock.span(4000)).toEqual({ from: 3900, at: 4900, to: 4950 });
    clock.learn(4830, 4000);
    expect(clock.calibrated).toBe(true);
    expect(clock.epoch()).toBe(810); // the outlier is left out
    // The meter hears speech up to 70 ms late, so the clock may run that late.
    expect(clock.span(4000)).toEqual({ from: 4680, at: 4810, to: 4870 });
  });

  it("calibrated by matches the meter heard late, a turn just before a move can still have begun before it", () => {
    // The audio began at 800; the meter heard each calibrating turn 65 ms late.
    const clock = new AudioClock(1000);
    clock.report(1300, 400);
    clock.learn(1665, 800);
    clock.learn(2665, 1800);
    clock.learn(3665, 2800);
    expect(clock.epoch()).toBe(865);
    // The candidate began speaking at 4998 and jumped at 5000; the meter missed the onset.
    const span = clock.span(4198);
    expect(span.from).toBeLessThanOrEqual(4998);
    expect(placeTurn([], span, [0, 5000, 9000])).toMatchObject({ ambiguous: true, visits: [0, 1] });
  });

  it("isn't calibrated by one false match, however many turns follow unmatched", () => {
    // The meter missed a turn's start and caught a cough 200 ms later.
    const clock = new AudioClock(1000);
    clock.report(1300, 400);
    clock.learn(3100, 2000); // in fact the audio began at 900, not 1100
    expect(clock.calibrated).toBe(false);
    expect(clock.epoch()).toBe(900);
    // Two true matches don't agree with it: still not enough on their own.
    clock.learn(3500, 2600);
    clock.learn(4110, 3200);
    expect(clock.calibrated).toBe(false);
    clock.learn(4705, 3800);
    expect(clock.epoch()).toBe(905);
  });

  it("takes the transport's connection as the earliest the audio can have begun", () => {
    const clock = new AudioClock(1000);
    clock.connected(870); // audio can't have reached the server before 870 (less the event's lag)
    clock.report(1300, 400);
    expect(clock.span(4000)).toEqual({ from: 4820, at: 4900, to: 4950 });
  });
});

describe("placeTurn", () => {
  const starts = [0, 5000, 9000]; // three visits

  it("files the turn by the first onset in its span", () => {
    expect(placeTurn([3000, 5120, 5080, 6000], { from: 5050, at: 5100, to: 5150 }, starts)).toEqual({
      visit: 1,
      onset: 5080,
      unique: false, // two onsets in the span: not a clean measurement
      ambiguous: false,
      visits: [1],
    });
  });

  it("an onset doesn't decide a span that crosses a move: it may not be the turn's own", () => {
    // Speech began at 4995 and the meter caught it at 5010; or the meter missed
    // it and caught a cough. Nothing tells the two apart: the candidate places it.
    const placed = placeTurn([5010], { from: 4950, at: 5010, to: 5070 }, starts);
    expect(placed).toEqual({ visit: 1, onset: undefined, unique: false, ambiguous: true, visits: [0, 1] });
    const before = placeTurn([4950], { from: 4050, at: 5050, to: 5100 }, starts);
    expect(before).toEqual({ visit: 0, onset: undefined, unique: false, ambiguous: true, visits: [0, 1] });
    const both = placeTurn([5020, 4980], { from: 4950, at: 5015, to: 5075 }, starts);
    expect(both).toMatchObject({ onset: undefined, ambiguous: true, visits: [0, 1] });
    // Inside one visit, it places (and measures) the turn.
    const clean = placeTurn([6000], { from: 5600, at: 6100, to: 6150 }, starts);
    expect(clean).toEqual({ visit: 1, onset: 6000, unique: true, ambiguous: false, visits: [1] });
  });

  it("once calibrated, speech the meter missed just before a jump, with a cough just after it, is the candidate's to place", () => {
    // The audio began at 800, and the meter heard each calibrating turn on time.
    const clock = new AudioClock(1000);
    clock.report(1300, 400);
    clock.learn(1600, 800);
    clock.learn(2600, 1800);
    clock.learn(3600, 2800);
    expect(clock.calibrated).toBe(true);
    // The candidate began at 4990 (the server reports it 60 ms late, at 4250 ms
    // of audio), the jump came at 5000, and the meter caught only a cough at 5080.
    const span = clock.span(4250);
    expect(span.from).toBeLessThanOrEqual(4990);
    expect(span.to).toBeGreaterThanOrEqual(5080);
    const placed = placeTurn([5080], span, starts);
    expect(placed).toMatchObject({ onset: undefined, ambiguous: true, visits: [0, 1] });
  });

  it("with no onset, a span that crosses a move is ambiguous between the visits it touches", () => {
    expect(placeTurn([], { from: 4950, at: 5010, to: 5070 }, starts)).toEqual({
      visit: 1, // 70 ms after the move, 50 before
      onset: undefined,
      unique: false,
      ambiguous: true,
      visits: [0, 1],
    });
    expect(placeTurn([], { from: 4900, at: 4990, to: 5040 }, starts)).toEqual({
      visit: 0, // 100 ms before, 40 after
      onset: undefined,
      unique: false,
      ambiguous: true,
      visits: [0, 1],
    });
    expect(placeTurn([], { from: 4900, at: 7000, to: 9100 }, starts).visits).toEqual([0, 1, 2]);
    expect(placeTurn([], { from: 5040, at: 5100, to: 5160 }, starts)).toEqual({
      visit: 1,
      onset: undefined,
      unique: false,
      ambiguous: false,
      visits: [1],
    });
  });
});
