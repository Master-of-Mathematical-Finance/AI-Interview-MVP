export type MicrophoneProblem = "denied" | "missing" | "busy" | "unsupported";

export class MicrophoneError extends Error {
  readonly name = "MicrophoneError";

  constructor(readonly problem: MicrophoneProblem) {
    super(`Microphone unavailable: ${problem}`);
  }
}

/** Maps a getUserMedia failure to what the student can do about it. */
export function microphoneProblem(error: unknown): MicrophoneProblem {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unsupported";
}

export type RequestMicrophone = () => Promise<MediaStream>;

export const requestMicrophone: RequestMicrophone = async () => {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new MicrophoneError("unsupported");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    throw new MicrophoneError(microphoneProblem(error));
  }
};

export const MICROPHONE_MESSAGES: Record<MicrophoneProblem, string> = {
  denied:
    "Superday needs your microphone for a voice interview. Allow microphone access for this site in your browser's address bar or settings, then try again.",
  missing: "No microphone was found. Connect one, then try again.",
  busy: "Your microphone is in use by another app. Close that app, then try again.",
  unsupported: "This browser can't record audio. Try the latest Chrome, Edge, Firefox or Safari.",
};
