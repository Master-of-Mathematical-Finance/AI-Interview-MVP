import { afterEach, describe, expect, it, vi } from "vitest";

import { MicrophoneError, microphoneProblem, requestMicrophone } from "./microphone";

const domError = (name: string) => new DOMException("x", name);

describe("microphoneProblem", () => {
  it.each([
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
    ["NotFoundError", "missing"],
    ["NotReadableError", "busy"],
    ["TypeError", "unsupported"],
  ])("maps %s to %s", (name, problem) => {
    expect(microphoneProblem(domError(name))).toBe(problem);
  });
});

describe("requestMicrophone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for audio only", async () => {
    const stream = {} as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    await expect(requestMicrophone()).resolves.toBe(stream);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  });

  it("reports a denied permission", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(domError("NotAllowedError")) },
    });
    await expect(requestMicrophone()).rejects.toEqual(new MicrophoneError("denied"));
  });

  it("reports browsers without getUserMedia", async () => {
    vi.stubGlobal("navigator", {});
    await expect(requestMicrophone()).rejects.toEqual(new MicrophoneError("unsupported"));
  });
});
