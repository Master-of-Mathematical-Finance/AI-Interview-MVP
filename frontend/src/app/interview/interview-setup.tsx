"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Icon } from "@/components/ui/icons";
import { VoiceSamples } from "@/components/interview/voice-samples";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { MIXED, TOPICS, type BankTrack } from "@/lib/bank";
import {
  MAX_QUESTIONS,
  DEFAULT_VOICE,
  VOICES,
  interviewApi,
  type InterviewApi,
  type InterviewSession,
  type KeyStatus,
  type Voice,
} from "@/lib/interview/api";
import { estimateMinutes } from "@/lib/interview/call";
import {
  clearOpenAIKey,
  askKeyStorage,
  savedKeyIs,
  readOpenAIKey,
  readKeyStorage,
  readSignIn,
  saveOpenAIKey,
  setKeyStorage,
  useKeySignIn,
  useKeyStorage,
  useOpenAIKey,
  type SavedKey,
} from "@/lib/openai-key";
import { ApiError } from "@/lib/api";
import { voiceCallSupported } from "@/lib/interview/realtime-session";
import { readVoice, rememberVoice, voiceName } from "@/lib/interview/voices";
import { browserRecognition } from "@/lib/interview/use-dictation";

const QUICK_PICKS = [3, 5, 8, 10];
const VOICE_OPTIONS = VOICES.map((v) => ({ value: v, label: voiceName(v) }));
const SETUP_TOPICS = [MIXED, ...TOPICS];

/** `pointsFrom` is an earlier interview, whose points on the question can be opened in this one. */
export const callHref = (sessionId: string, voice: Voice, pointsFrom?: string) =>
  `/interview/${sessionId}?voice=${encodeURIComponent(voice)}${pointsFrom ? `&points=${encodeURIComponent(pointsFrom)}` : ""}`;

const noSubscribe = () => () => {};
/** Whether this browser can take spoken answers: the live interviewer needs WebRTC and a mic, the read-aloud call speech recognition. */
const recordsHere = () => voiceCallSupported() || Boolean(browserRecognition());
const micHere = () => Boolean(navigator.mediaDevices?.getUserMedia);

const NO_RECORDING =
  "This browser can't record your answers, and interviews are answered out loud. Open Superday in Chrome, Edge, Safari or Firefox to start one.";

/** Mic and transcription readiness; only mentions the browser when something is missing. */
function SupportChecks() {
  // Unknown until the page is in the browser.
  const records = useSyncExternalStore(noSubscribe, recordsHere, () => null);
  const mic = useSyncExternalStore(noSubscribe, micHere, () => null);
  if (records === null) return <ul className="setup__checks" />;
  const issues = [!records && NO_RECORDING, records && !mic && "Allow microphone access when your browser asks"].filter(
    (x): x is string => Boolean(x),
  );
  return (
    <ul className="setup__checks">
      {issues.length ? (
        issues.map((text) => (
          <li key={text} className="is-warn">
            <Icon name="x" /> {text}
          </li>
        ))
      ) : (
        <li>
          <Icon name="check" /> Mic and transcription ready
        </li>
      )}
    </ul>
  );
}

const KEY_REJECTED = "OpenAI didn't accept this key";
const KEY_UNCHECKED = "OpenAI couldn't check this key. Try again to use it anyway";
const KEY_MISSING = "Enter your OpenAI key to start";

const KEY_UNUSABLE = "Your saved key can't be used any more. Enter it again";

const KeyHint = ({ kept }: { kept: string }) => (
  <span className="field__hint" id="openai-key-hint">
    It runs the interviewer&apos;s voice, the transcript and the scoring, and OpenAI bills you for them. {kept}
  </span>
);
const KEPT_BY_US = "We keep the key encrypted in our database, only for your account, until you delete it here.";
const KEPT_IN_TAB =
  "It is sent only to our server, never stored there, and forgotten when you close this tab or sign out.";

const KeyError = ({ error }: { error: string }) => (
  <span className="field__error" id="openai-key-error" role="alert">
    {error}
  </span>
);

/** The key our server keeps for the student: which one it is, and what can be done with it. */
function SavedKeyField({
  saved,
  error,
  disabled,
  replaceRef,
  onReplace,
  onDelete,
  onReturn,
}: {
  saved: SavedKey;
  error: string | null;
  disabled: boolean;
  replaceRef: React.RefObject<HTMLButtonElement | null>;
  onReplace: () => void;
  onDelete: () => void;
  /** Goes back to the interview that needed a key; absent when none did. */
  onReturn?: () => void;
}) {
  return (
    <section className="setup__sec" id="openai-key" aria-labelledby="openai-key-title">
      <h3 className="setup__h" id="openai-key-title">
        Your OpenAI key
      </h3>
      <div className="field">
        <div className="iv-key__saved">
          <p>
            <Icon name="check" /> Saved, ending in <b>{saved.last_four}</b>
          </p>
          {onReturn ? (
            <button type="button" className="btn btn--ghost btn--sm" disabled={disabled} onClick={onReturn}>
              Go back to your interview
            </button>
          ) : null}
          <button
            ref={replaceRef}
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={disabled}
            onClick={onReplace}
          >
            Replace key
          </button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={disabled} onClick={onDelete}>
            Delete key
          </button>
        </div>
        {error ? <KeyError error={error} /> : null}
        <KeyHint kept={KEPT_BY_US} />
      </div>
    </section>
  );
}

/** Where the student enters their own OpenAI key: needed before an interview starts. */
function KeyField({
  value,
  kept,
  error,
  disabled,
  inputRef,
  onChange,
  onSave,
  saveLabel,
  onRemove,
  removeLabel,
}: {
  value: string;
  /** Says where the key goes. */
  kept: string;
  error: string | null;
  disabled: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  /** Checks and keeps what is typed; absent when it is already kept. */
  onSave?: () => void;
  saveLabel: string;
  /** Absent when there is nothing to remove, typed or kept. */
  onRemove?: () => void;
  removeLabel: string;
}) {
  return (
    <section className="setup__sec" id="openai-key">
      <h3 className="setup__h">
        <label htmlFor="openai-key-input">Your OpenAI key</label>
      </h3>
      <div className={`field${error ? " has-error" : ""}`}>
        <form
          className="iv-key__form"
          onSubmit={(e) => {
            e.preventDefault();
            onSave?.();
          }}
        >
          <input
            ref={inputRef}
            id="openai-key-input"
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-…"
            value={value}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "openai-key-error openai-key-hint" : "openai-key-hint"}
            onChange={(e) => onChange(e.target.value)}
          />
          {onSave ? (
            <button type="submit" className="btn btn--ghost" disabled={disabled}>
              {saveLabel}
            </button>
          ) : null}
          {onRemove ? (
            <button type="button" className="btn btn--ghost" disabled={disabled} onClick={onRemove}>
              {removeLabel}
            </button>
          ) : null}
        </form>
        {error ? <KeyError error={error} /> : null}
        <KeyHint kept={kept} />
      </div>
    </section>
  );
}

/** Pick a topic, how many questions and a voice, then start. */
export function InterviewSetup({ api = interviewApi }: { api?: InterviewApi }) {
  const signIn = useKeySignIn();
  // `?practise=<question id>`, from the question pages: a one-question interview,
  // which starts by itself if there is a key already.
  const params = useSearchParams();
  const practise = params.get("practise");
  // Practise interviews being created, by sign-in and link, until they are opened:
  // leaving a question and coming back to it uses its own instead of making another.
  const [unopened] = useState(() => new Map<string, Promise<InterviewSession>>());
  // Another question or interview to return to, or a new sign-in (in another tab, say), starts afresh:
  // nothing typed, agreed to or under way carries over.
  const id = `${signIn} ${params}`;
  return <Setup key={id} id={id} api={api} signIn={signIn} practise={practise} unopened={unopened} />;
}

function Setup({
  id,
  api,
  signIn,
  practise,
  unopened,
}: {
  id: string;
  api: InterviewApi;
  signIn: string | null;
  practise: string | null;
  unopened: Map<string, Promise<InterviewSession>>;
}) {
  const router = useRouter();
  const toast = useToast();
  // False once it is known that this browser can't take spoken answers: nothing starts then.
  const canRecord = useSyncExternalStore(noSubscribe, recordsHere, () => true);
  const [tracks, setTracks] = useState<BankTrack[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [topic, setTopic] = useState(MIXED.id);
  const [length, setLength] = useState(3);
  const [draft, setDraft] = useState<string | null>(null);
  const remembered = useSyncExternalStore(noSubscribe, readVoice, () => DEFAULT_VOICE);
  const [chosen, setChosen] = useState<Voice | null>(null);
  const voice = chosen ?? remembered;
  const setVoice = (next: Voice) => {
    setChosen(next);
    rememberVoice(next);
  };
  const [listening, setListening] = useState(false);
  const [starting, setStarting] = useState(false);
  // Where the key is kept; null until the server says whether it can keep one.
  const storage = useKeyStorage();
  const saved = storage?.saved?.usable ? storage.saved : null;
  const [replacing, setReplacing] = useState(false);
  const storedKey = useOpenAIKey();
  // What is typed in the key field, until it is accepted (then it is the stored one).
  const [typedKey, setTypedKey] = useState<string | null>(null);
  // Also when a saved key turns up (from another tab) while one is typed: Start uses what is on screen.
  const editing = replacing || typedKey !== null;
  // The latest attempt to save a key or start: one left behind does nothing more.
  const attempt = useRef(0);
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  // The saved key and the field take each other's place: focus follows, once what is there can take it.
  const moveFocus = useRef(false);
  useEffect(() => {
    const target = keyInput.current ?? replaceButton.current;
    if (!moveFocus.current || !target || target.disabled) return;
    moveFocus.current = false;
    target.focus();
  });
  const key = (typedKey ?? storedKey ?? "").trim();
  const hasKey = Boolean(storedKey || saved);
  const [practiseTried, setPractiseTried] = useState(false);
  const params = useSearchParams();
  // The interview that sent the student here for a working key.
  const returnTo = params.get("return");
  // Next.js keeps this route's state while another page is shown. Clear what
  // was in flight when the view is hidden, so Start (or the same practise
  // question again) works when the student returns, and a key typed but not
  // saved, which would outlive a sign-out.
  useEffect(
    () => () => {
      attempt.current += 1;
      setStarting(false);
      setSavingKey(false);
      setKeyError(null);
      setPractiseTried(false);
      setTypedKey(null);
      setReplacing(false);
      setListening(false);
    },
    [],
  );

  useEffect(() => {
    let live = true;
    api
      .tracks()
      .then((t) => live && setTracks(t))
      .catch(() => live && setLoadError(true));
    askKeyStorage(api.keyStorage, (now) => {
      const inTab = readOpenAIKey();
      if (!live || !now.can_save || !inTab || now.saved?.usable) return;
      // Kept in the tab by the earlier version. It goes from there; the student sees
      // it in the field, and it is saved when they start or press Save.
      clearOpenAIKey();
      setTypedKey((typed) => typed ?? inTab);
    }).catch(
      // Not known: a key is kept for this tab only, as where the server can't keep one.
      () => live && !readKeyStorage() && setKeyStorage({ can_save: false, saved: null }),
    );
    return () => {
      live = false;
    };
  }, [api]);

  const trackFor = (id: string) => tracks?.find((t) => t.slug === id) ?? null;
  const count = (id: string) => trackFor(id)?.question_count ?? 0;
  const track = trackFor(topic);
  const max = Math.max(1, Math.min(MAX_QUESTIONS, track?.question_count ?? MAX_QUESTIONS));
  const n = Math.max(1, Math.min(max, length));
  const commit = (value: number) => {
    setLength(Math.max(1, Math.min(max, Math.round(value) || 1)));
    setDraft(null);
  };

  /** Begins an attempt: `latest` until another begins or the page is left, and it `counts` while the sign-in lasts too. */
  const begin = () => {
    const mine = ++attempt.current;
    const latest = () => attempt.current === mine;
    return { latest, counts: () => latest() && readSignIn() === signIn };
  };

  /** Checks the key with OpenAI and keeps it, or says why not. */
  const acceptKey = async (counts: () => boolean): Promise<boolean> => {
    const rejected = () => {
      if (storedKey === key) clearOpenAIKey();
      // The server deletes the one it keeps if that is the one.
      if (!key) {
        savedKeyIs(null);
        moveFocus.current = true;
      } else if (saved) void askKeyStorage(api.keyStorage).catch(() => {});
      setTypedKey(key);
      setKeyError(KEY_REJECTED);
      return false;
    };
    let status: KeyStatus;
    try {
      // A character no key has (a curly quote, an invisible space) can't even be sent in a header.
      status = !key ? await api.checkKey() : /^[\x21-\x7e]+$/.test(key) ? await api.checkKey(key) : "rejected";
    } catch (error) {
      if (key || !(error instanceof ApiError) || error.status !== 503 || !counts()) throw error;
      // Deleted elsewhere since, or our server is only busy: then the key is still there.
      await askKeyStorage(api.keyStorage);
      if (readKeyStorage()?.saved?.usable || !counts()) throw error;
      moveFocus.current = true;
      setKeyError(KEY_MISSING);
      return false;
    }
    if (!counts()) return false;
    if (status === "rejected") return rejected();
    // OpenAI couldn't say. The student decides, knowing it: a restricted key can be
    // good for interviews and never for the check, so refusing it would shut them out.
    // Told means the message is still there: it goes with any change or attempt.
    if (status === "unknown" && keyError !== KEY_UNCHECKED) {
      setKeyError(KEY_UNCHECKED);
      return false;
    }
    const kept = readKeyStorage();
    if (key && typedKey === null) {
      // The tab's own key, which nobody just entered: it never replaces one our server keeps.
      // It is gone if our server was found to keep keys meanwhile: to the field, if the server has none.
      if (!readOpenAIKey() && !kept?.saved?.usable) return false;
    } else if (key && kept?.can_save) {
      try {
        const now = await api.saveKey(key);
        if (!counts()) return false;
        savedKeyIs(now);
      } catch (error) {
        if (error instanceof ApiError && error.status === 424 && counts()) return rejected();
        throw error;
      }
    } else if (key) saveOpenAIKey(key);
    setTypedKey(null);
    setReplacing(false);
    return true;
  };

  const saveKey = async () => {
    const { latest, counts } = begin();
    setPractiseTried(true); // saving a key isn't starting
    setKeyError(null);
    setSavingKey(true);
    try {
      if (await acceptKey(counts)) {
        if (key) toast(readKeyStorage()?.can_save ? "Key saved" : "Key saved for this tab");
        moveFocus.current = true;
        const itsVoice = VOICES.find((v) => v === params.get("voice")) ?? voice;
        const itsPoints = params.get("points") ?? undefined;
        if (returnTo) router.push(callHref(encodeURIComponent(returnTo), itsVoice, itsPoints));
      }
    } catch {
      if (counts()) toast("Couldn't check the key. Check your connection and try again.", "error");
    }
    if (latest()) setSavingKey(false);
  };

  const deleteKey = async () => {
    const { latest, counts } = begin();
    setKeyError(null);
    setSavingKey(true);
    try {
      await api.deleteKey();
      if (counts()) {
        savedKeyIs(null);
        moveFocus.current = true;
        toast("Key deleted");
      }
    } catch {
      if (counts()) toast("Couldn't delete the key. Check your connection and try again.", "error");
    }
    if (latest()) setSavingKey(false);
  };

  const createSession = async (counts: () => boolean) => {
    if (!practise) return api.createSession({ trackId: track!.id, questionCount: n });
    const making = unopened.get(id);
    if (making) return making;
    const question = await api.question(practise);
    const own = question && trackFor(question.topic);
    if (!question || !own || !counts()) return null;
    const session = api.createSession({ trackId: own.id, questionIds: [question.id] });
    unopened.set(id, session);
    session.catch(() => unopened.delete(id));
    return session;
  };

  const start = async () => {
    if (!practise && !track?.question_count) {
      toast("No questions match these settings yet", "error");
      return;
    }
    if (!key && !saved) {
      setKeyError(KEY_MISSING);
      keyInput.current?.focus();
      return;
    }
    const { latest, counts } = begin();
    // An attempt left behind leaves the one after it alone.
    const stop = () => latest() && setStarting(false);
    setPractiseTried(true);
    setListening(false); // ends a sample that still plays
    setStarting(true);
    setKeyError(null);
    try {
      const accepted = await acceptKey(counts);
      const session = accepted ? await createSession(counts) : null;
      if (!accepted || !counts()) return stop();
      if (session) {
        unopened.delete(id);
        if (practise) router.replace(callHref(session.id, voice));
        else router.push(callHref(session.id, voice));
        return;
      }
      toast("That question isn't available for a mock interview.", "error");
      router.replace("/interview");
    } catch {
      if (counts()) toast("Couldn't start the interview. Check your connection and try again.", "error");
    }
    stop();
  };

  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  useEffect(() => {
    if (practise && tracks && storage && hasKey && !editing && canRecord && !practiseTried) void startRef.current();
  }, [practise, tracks, storage, hasKey, editing, canRecord, practiseTried]);

  if (practise && (starting || ((hasKey || !storage) && !editing && canRecord && !practiseTried && !loadError))) {
    return (
      <div className="card sum-wait">
        <div className="spinner" />
        <p className="sweep-shimmer">{starting || hasKey ? "Starting your interview…" : "Getting ready…"}</p>
      </div>
    );
  }

  return (
    <div className="iv-setup">
      <div className="setup">
        <div className="setup__form">
          {saved && !editing ? (
            <SavedKeyField
              saved={saved}
              error={keyError}
              disabled={starting || savingKey}
              replaceRef={replaceButton}
              onReplace={() => {
                moveFocus.current = true;
                setReplacing(true);
                setKeyError(null);
              }}
              onDelete={() => void deleteKey()}
              onReturn={returnTo ? () => void saveKey() : undefined}
            />
          ) : (
            <KeyField
              value={typedKey ?? storedKey ?? ""}
              kept={storage?.can_save ? KEPT_BY_US : storage ? KEPT_IN_TAB : ""}
              error={keyError ?? (storage?.saved && !saved ? KEY_UNUSABLE : null)}
              disabled={starting || savingKey || !storage}
              saveLabel={returnTo ? "Save key and go back" : "Save key"}
              onSave={key && (returnTo || key !== storedKey) ? () => void saveKey() : undefined}
              inputRef={keyInput}
              onChange={(value) => {
                setTypedKey(value);
                setKeyError(null);
              }}
              removeLabel={saved ? "Keep the saved key" : storage?.saved ? "Delete key" : "Remove key"}
              onRemove={
                storage?.saved && !saved
                  ? () => void deleteKey()
                  : saved || typedKey || storedKey
                    ? () => {
                        clearOpenAIKey();
                        setTypedKey(null);
                        setKeyError(null);
                        setReplacing(false);
                        moveFocus.current = true;
                      }
                    : undefined
              }
            />
          )}

          {practise ? null : (
            <section className="setup__sec">
              <h3 className="setup__h" id="setup-topic">
                What do you want to practise?
              </h3>
              <div className="topic-grid" role="radiogroup" aria-labelledby="setup-topic">
                {SETUP_TOPICS.map((t) => {
                  const on = t.id === topic;
                  const c = count(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`topic-opt${on ? " is-active" : ""}`}
                      data-topic={t.id === MIXED.id ? "all" : t.id}
                      role="radio"
                      aria-checked={on}
                      onClick={() => setTopic(t.id)}
                    >
                      <Icon name={t.icon} />
                      <span className="topic-opt__name">{t.name}</span>
                      <span className="topic-opt__n" title={`${c} questions`}>
                        {tracks ? c : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="setup__sec setup__row">
            {practise ? null : (
              <div>
                <h3 className="setup__h">How many questions?</h3>
                <div className="qcount">
                  <div className="stepper">
                    <button type="button" aria-label="Fewer questions" disabled={n <= 1} onClick={() => commit(n - 1)}>
                      &minus;
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={max}
                      value={draft ?? n}
                      inputMode="numeric"
                      aria-label="Number of questions"
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={() => draft != null && commit(parseInt(draft, 10))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && draft != null) commit(parseInt(draft, 10));
                      }}
                    />
                    <button type="button" aria-label="More questions" disabled={n >= max} onClick={() => commit(n + 1)}>
                      +
                    </button>
                  </div>
                  <div className="segmented" role="group" aria-label="Quick picks">
                    {QUICK_PICKS.map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={v === n ? "is-active" : undefined}
                        aria-pressed={v === n}
                        disabled={v > max}
                        onClick={() => commit(v)}
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
            <div className="setup__voice">
              <div className="setup__voicehead">
                <h3 className="setup__h">Interviewer voice</h3>
                {hasKey ? (
                  <button type="button" className="link-btn" onClick={() => setListening(true)}>
                    Hear the voices
                  </button>
                ) : null}
              </div>
              <Select value={voice} options={VOICE_OPTIONS} onChange={setVoice} label="Interviewer voice" />
              {listening ? (
                <VoiceSamples voice={voice} onChange={setVoice} onClose={() => setListening(false)} />
              ) : null}
            </div>
          </section>

          <div className="setup__go">
            <button
              type="button"
              className="btn btn--primary btn--lg"
              onClick={start}
              disabled={starting || savingKey || !tracks || !storage || !canRecord}
            >
              <Icon name="mic" /> {starting ? "Starting…" : "Start interview"}
            </button>
            <div className="setup__meta">
              <p className="setup__estimate">
                {loadError ? (
                  "Couldn't load the question bank. Refresh to try again."
                ) : practise ? (
                  "One question, the one you picked"
                ) : track?.question_count ? (
                  <>
                    <Icon name="clock" /> About <b>{estimateMinutes(n, topic)} minutes</b>
                  </>
                ) : tracks ? (
                  "No questions match these settings yet"
                ) : null}
              </p>
              <SupportChecks />
            </div>
          </div>
          <p className="setup__fine">
            <span>
              The interview runs on OpenAI&apos;s realtime voice model, so your voice is sent to OpenAI during the call.
              Your transcript is saved and graded after it.
            </span>
          </p>
        </div>

        <figure className="setup__photo">
          {/* eslint-disable-next-line @next/next/no-img-element -- remote photo, as in the prototype */}
          <img
            src="https://images.unsplash.com/photo-1497366811353-6870744d04b2?auto=format&fit=crop&q=80&w=1000"
            alt="An empty meeting room with a long table"
          />
          <figcaption>
            <ol className="setup__how">
              <li>
                <b>A live conversation.</b> The interviewer asks, listens and follows up. Talk any time to interrupt.
              </li>
              <li>
                <b>Jump around freely.</b> Pick any question from the list to go back.
              </li>
              <li>
                <b>Feedback at the end.</b> Scores, a summary and model answers.
              </li>
            </ol>
          </figcaption>
        </figure>
      </div>
    </div>
  );
}
