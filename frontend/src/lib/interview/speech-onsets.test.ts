import { describe, expect, it } from "vitest";

import { OnsetDetector, nearestOnset } from "./speech-onsets";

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

describe("nearestOnset", () => {
  it("picks the onset nearest the estimate, within the window", () => {
    expect(nearestOnset([1000, 4950, 6000], 5050, 1000)).toBe(4950);
    expect(nearestOnset([1000, 4950, 5020], 5050, 1000)).toBe(5020);
    expect(nearestOnset([1000], 5050, 1000)).toBeUndefined();
    expect(nearestOnset([], 5050, 1000)).toBeUndefined();
  });
});
