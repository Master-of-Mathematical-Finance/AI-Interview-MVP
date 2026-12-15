"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { Select } from "@/components/ui/select";
import { emailRequirement, isAllowedEmail } from "@/lib/auth/email";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { safeNextPath } from "@/lib/auth/routes";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthError = { message: string; code?: string; name?: string } | null;

/** The slice of Supabase Auth this form uses: email + password, any email address. */
export interface PasswordAuth {
  signUp(args: {
    email: string;
    password: string;
    options: { data: Record<string, string>; emailRedirectTo?: string };
  }): Promise<{
    data: { session: unknown; user: { identities?: unknown[] | null } | null };
    error: AuthError;
  }>;
  signInWithPassword(args: { email: string; password: string }): Promise<{ error: AuthError }>;
  resetPasswordForEmail(email: string, options: { redirectTo: string }): Promise<{ error: AuthError }>;
  /** Confirms a new account with the 6-digit code from its Confirm signup email. */
  verifyOtp(args: { email: string; token: string; type: "signup" }): Promise<{
    data: { session: unknown };
    error: AuthError;
  }>;
  resend(args: {
    type: "signup";
    email: string;
    options?: { emailRedirectTo?: string };
  }): Promise<{ error: AuthError }>;
}

export type AuthMode = "signin" | "signup";

export const COHORTS = ["MMF ’27", "MMF ’26", "MMF ’28", "Other"] as const;
const COHORT_OPTIONS = COHORTS.map((c) => ({ value: c, label: c }));

const COPY = {
  signin: {
    title: "Welcome back.",
    lede: "Sign in to see your solved questions, saved questions and mock interview scores.",
    submit: "Sign in",
    pending: "Signing in…",
  },
  signup: {
    title: "Create your account.",
    lede: "Track what you have solved, save questions for later and keep your mock interview scores.",
    submit: "Create account",
    pending: "Creating account…",
  },
} as const;

const UNEXPECTED = "Something went wrong on our side. Wait a minute and try again.";
/**
 * The only answer to "send a new code" after sign-up. It must not depend on the account, and it
 * claims no delivery: Supabase may have throttled or skipped the send for this address.
 */
const NEUTRAL_RESEND =
  "We asked for a new code for this address. Asking can replace the earlier code, so use the code " +
  "in the newest email you get. You can ask again in a minute.";

/**
 * After any request for a new code, the button rests this long, whatever the account or the answer.
 * It matches Supabase's minimum gap between emails to one address, so a student following the page
 * isn't throttled, and the wait never depends on which addresses have accounts.
 */
export const RESEND_COOLDOWN_MS = 60_000;

/** The Confirm signup email carries this many digits (Supabase's email OTP length). */
export const CODE_LENGTH = 6;

/** Errors carried back to /sign-in in `?error=`, e.g. by /auth/callback. */
const PAGE_ERRORS: Record<string, string> = {
  link:
    "That email link has expired or was already used, or was opened in a different browser. " +
    "If you were confirming your account, try signing in; otherwise request a new link.",
};

interface SignInFormProps {
  mode?: AuthMode;
  /** The `next` query parameter: where to go after signing in, and kept when switching modes. */
  next?: string;
  /** The `error` query parameter, set when an email link could not be used. */
  pageError?: string;
  /** Injected in tests; defaults to the browser Supabase client. */
  auth?: PasswordAuth;
}

/** Keeps `?next=` when switching between sign in and create account. */
export function switchHref(mode: AuthMode, next?: string): string {
  const params = new URLSearchParams();
  if (mode === "signup") params.set("mode", "create");
  if (next) params.set("next", next);
  const query = params.toString();
  return query ? `/sign-in?${query}` : "/sign-in";
}

/** Where an email link lands: /auth/callback signs the student in, then goes on to `next`. */
export function emailLinkRedirect(next: string): string {
  const params = new URLSearchParams({ next: safeNextPath(next) });
  return `${window.location.origin}/auth/callback?${params.toString()}`;
}

function isUnconfirmed(error: NonNullable<AuthError>): boolean {
  return error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message);
}

/**
 * supabase-js returns a network failure (or a gateway error) as AuthRetryableFetchError instead
 * of throwing: Auth never answered, so the request can simply be retried.
 */
function isNoAnswer(error: AuthError): boolean {
  return error?.name === "AuthRetryableFetchError";
}

function isRateLimited(error: NonNullable<AuthError>): boolean {
  return Boolean(error.code?.startsWith("over_")) || /rate limit/i.test(error.message);
}

function signInErrorMessage(error: NonNullable<AuthError>): string {
  if (error.code === "invalid_credentials" || /invalid login credentials/i.test(error.message)) {
    return "That email and password don't match. Check them and try again.";
  }
  return "We couldn't sign you in just now. Wait a minute and try again.";
}

/** Supabase's answer to signing up an email that has an account, when "Confirm email" is off. */
function isExistingAccount(error: NonNullable<AuthError>): boolean {
  return error.code === "user_already_exists" || /already registered/i.test(error.message);
}

/**
 * Sign-up answers that don't depend on whether the address has an account: the password, the
 * address's domain, this browser's request rate, or no answer at all. Every other error (a send
 * that failed or was refused, a per-address or project email limit) can only happen when Supabase
 * tried to email a new address, while an address with an account gets a quiet success, so those
 * errors must look exactly like a success.
 */
function revealsNoAccount(error: NonNullable<AuthError>): boolean {
  return (
    isNoAnswer(error) ||
    error.code === "weak_password" ||
    error.code === "email_address_invalid" ||
    error.code === "over_request_rate_limit" ||
    error.code === "signup_disabled"
  );
}

function signUpErrorMessage(error: NonNullable<AuthError>): string {
  if (error.code === "weak_password") {
    return "Choose a stronger password: longer, and not a common one.";
  }
  // Supabase refuses example and test domains (example.com, *.test), which can't receive email.
  if (error.code === "email_address_invalid") {
    return "That email address can't receive email. Use an address you can open.";
  }
  if (isRateLimited(error)) {
    return "Too many attempts from this browser just now. Wait a few minutes and try again.";
  }
  return "We couldn't create your account just now. Wait a minute and try again.";
}

/** Supabase couldn't send the email (SMTP failure, or built-in email refusing a non-team address). */
function deliveryErrorMessage(error: NonNullable<AuthError>): string | null {
  if (error.code === "email_address_not_authorized") {
    return "We can't email that address yet: this site's email service only reaches its team. Try again later.";
  }
  if (error.code === "email_send_failed" || /error sending/i.test(error.message)) {
    return "We couldn't send the email just now. Wait a minute, then send a new code.";
  }
  return null;
}

function verifyErrorMessage(error: NonNullable<AuthError>): string {
  if (isRateLimited(error)) return "Too many attempts just now. Wait a few minutes and try again.";
  if (error.code !== "otp_expired") return UNEXPECTED;
  return "That code is wrong or has expired. Check the newest email from Superday, or send a new code.";
}

type CodeState = "sent" | "not-sent";
/** What a resend request showed: whether Supabase accepted it, and the error shown, if any. */
type Outcome = { state: CodeState; error: string | null };

export function SignInForm({ mode = "signin", next, pageError, auth }: SignInFormProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [cohort, setCohort] = useState<string>(COHORTS[0]);
  const [error, setError] = useState<string | null>(
    pageError && Object.hasOwn(PAGE_ERRORS, pageError) ? PAGE_ERRORS[pageError] : null,
  );
  const [pending, setPending] = useState(false);
  /** "forgot" asks for the email to reset; the "sent-*" views follow an email being sent. */
  const [code, setCode] = useState("");
  /** A quiet confirmation, e.g. "We sent a new code", shown on the code view. */
  const [notice, setNotice] = useState<string | null>(null);
  /** After a password sign-in: whether Supabase accepted the request for a code. */
  const [codeState, setCodeState] = useState<CodeState>("not-sent");
  /**
   * Addresses whose "send a new code" is resting after a request (see RESEND_COOLDOWN_MS), with
   * what that request's answer showed, so reopening the code view inside the minute shows it again.
   */
  const [resting, setResting] = useState<ReadonlyMap<string, Outcome>>(new Map());
  /** The same, current at any moment: a handler reads it after an await, when its snapshot may be stale. */
  const restingNow = useRef(new Map<string, Outcome>());
  const restTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = restTimers.current;
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, []);
  const [view, setView] = useState<"form" | "forgot" | "verify" | "sent-reset">("form");
  const [sentTo, setSentTo] = useState("");
  const copy = COPY[mode];
  const destination = safeNextPath(next);

  const getAuth = () => auth ?? (getSupabaseBrowserClient().auth as unknown as PasswordAuth);

  function enterApp() {
    router.replace(destination);
    router.refresh();
  }

  async function submit(event: FormEvent) {
    try {
      await submitCredentials(event);
    } catch {
      setPending(false);
      setError(UNEXPECTED);
    }
  }

  async function sendReset(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!isAllowedEmail(address)) {
      setError(emailRequirement());
      return;
    }
    setError(null);
    setPending(true);
    try {
      const { error: resetError } = await getAuth().resetPasswordForEmail(address, {
        redirectTo: emailLinkRedirect("/reset-password"),
      });
      setPending(false);
      // Supabase can rate-limit a repeat email to a known address while answering an unknown one
      // with success, so every answer gets the same acknowledgement: this must not reveal who has
      // an account. Only a failed request (thrown) shows an error.
      void resetError;
    } catch {
      setPending(false);
      setError(UNEXPECTED);
      return;
    }
    setSentTo(address);
    setView("sent-reset");
  }

  async function submitCredentials(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    const displayName = name.trim();
    if (mode === "signup" && !displayName) {
      setError("Enter your name.");
      return;
    }
    if (!isAllowedEmail(address)) {
      setError(emailRequirement());
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }
    if (mode === "signup" && password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setError(null);
    setPending(true);

    if (mode === "signin") {
      const { error: signInError } = await getAuth().signInWithPassword({ email: address, password });
      if (signInError && isUnconfirmed(signInError)) {
        // The password was right but the account was never confirmed: send a fresh code, unless
        // this address asked within the last minute (then the newest email still holds the code).
        setPassword("");
        const earlier = restingNow.current.get(address);
        if (earlier) {
          showCodeEntry(address, earlier.state);
          setError(earlier.error);
          return;
        }
        const sent = await sendNewCode(address, { quiet: true });
        showCodeEntry(address, sent ? "sent" : "not-sent");
        return;
      }
      if (signInError) {
        setPending(false);
        setError(signInErrorMessage(signInError));
        return;
      }
      enterApp();
      return;
    }

    const { data, error: signUpError } = await getAuth().signUp({
      email: address,
      password,
      options: { data: { display_name: displayName, cohort }, emailRedirectTo: emailLinkRedirect(destination) },
    });
    setPending(false);
    if (signUpError && !isExistingAccount(signUpError) && revealsNoAccount(signUpError)) {
      setError(signUpErrorMessage(signUpError));
      return;
    }
    if (!signUpError && data.session) {
      // "Confirm email" is off in Supabase: the account is ready.
      setPending(true);
      enterApp();
      return;
    }
    // How long Supabase takes to answer is not hidden here: anyone can send this same request to
    // the public Auth API with the anon key and time it, so padding the page's transition would
    // protect nothing. That timing is Supabase's to even out (see #129).
    // With "Confirm email" on, Supabase answers an existing email the same way as a new one
    // (no session), and a failed email to a new address must look the same (see
    // revealsNoAccount), so this screen must not say which it was.
    setPassword("");
    showCodeEntry(address, "sent");
    // Sign-up has just asked for an email (or Supabase quietly did nothing): the same one-minute
    // rest as after a resend, whatever the outcome, so the button can't reveal which it was.
    rest(address, { state: "sent", error: null });
  }

  function showCodeEntry(address: string, state: CodeState) {
    setPending(false);
    setCodeState(state);
    setCode("");
    setSentTo(address);
    setView("verify");
  }

  /**
   * Asks Supabase for another Confirm signup email; returns whether it was sent.
   *
   * After sign-up nothing may depend on the account: Supabase sends (and can fail, or throttle
   * per address) only for an address with an account waiting, so every answer from Supabase gets
   * the same neutral acknowledgement there, which claims no delivery. Only a request that never got
   * an answer (thrown) shows an error. After sign-up any answered request rests the button for RESEND_COOLDOWN_MS. After a password sign-in the student has already proved the account exists, so the
   * answer is reported exactly: it says a code was sent only when Supabase returned no error.
   */
  async function sendNewCode(address: string, { quiet = false, exact = mode === "signin" } = {}): Promise<boolean> {
    setError(null);
    setNotice(null);
    let resendError: AuthError;
    try {
      // Same redirect as sign-up, so a project still on the default link template sends the
      // replacement link to /auth/callback and the student's destination survives.
      ({ error: resendError } = await getAuth().resend({
        type: "signup",
        email: address,
        options: { emailRedirectTo: emailLinkRedirect(destination) },
      }));
    } catch {
      setError(UNEXPECTED);
      return false;
    }
    if (isNoAnswer(resendError)) {
      setError(UNEXPECTED);
      return false;
    }
    if (!exact) {
      rest(address, { state: "sent", error: null });
      if (!quiet) setNotice(NEUTRAL_RESEND);
      return true;
    }
    // After a password sign-in the account is proven, so only an accepted request or a rate limit
    // rests the button; a failed send can be retried at once.
    if (resendError) {
      const message =
        resendError.code === "over_request_rate_limit"
          ? "Too many requests from this browser just now. Wait a few minutes, then send a new code."
          : isRateLimited(resendError)
            ? "Too many emails were sent just now. Wait a few minutes, then send a new code."
            : (deliveryErrorMessage(resendError) ??
              "We couldn't send a new code just now. Wait a minute and try again.");
      if (isRateLimited(resendError)) rest(address, { state: "not-sent", error: message });
      setError(message);
      return false;
    }
    rest(address, { state: "sent", error: null });
    // Supabase accepting the request doesn't prove an email went out (the account may have been
    // confirmed meanwhile), so the copy says what was asked, not what was sent.
    if (!quiet) setNotice("We asked for a new code. It replaces any earlier one. You can ask again in a minute.");
    return true;
  }

  /** Rests the button for this address only, so another address's code view isn't blocked. */
  function rest(address: string, outcome: Outcome) {
    const timers = restTimers.current;
    clearTimeout(timers.get(address));
    restingNow.current.set(address, outcome);
    setResting(new Map(restingNow.current));
    timers.set(
      address,
      setTimeout(() => {
        timers.delete(address);
        restingNow.current.delete(address);
        setResting((addresses) => {
          const left = new Map(addresses);
          left.delete(address);
          return left;
        });
      }, RESEND_COOLDOWN_MS),
    );
  }

  async function resendCode() {
    setPending(true);
    if (await sendNewCode(sentTo)) setCodeState("sent");
    setPending(false);
  }

  async function verifyCode(event: FormEvent) {
    event.preventDefault();
    const token = code.replace(/\s/g, "");
    setNotice(null);
    if (!new RegExp(`^\\d{${CODE_LENGTH}}$`).test(token)) {
      setError(`Enter the ${CODE_LENGTH}-digit code from the email.`);
      return;
    }
    setError(null);
    setPending(true);
    try {
      const { data, error: verifyError } = await getAuth().verifyOtp({ email: sentTo, token, type: "signup" });
      if (isNoAnswer(verifyError)) {
        // The code wasn't checked, so it isn't wrong: let the student send it again.
        setPending(false);
        setError(UNEXPECTED);
        return;
      }
      if (verifyError || !data.session) {
        setPending(false);
        setError(verifyError ? verifyErrorMessage(verifyError) : UNEXPECTED);
        return;
      }
    } catch {
      setPending(false);
      setError(UNEXPECTED);
      return;
    }
    enterApp();
  }

  function showForgot() {
    setError(null);
    setPassword("");
    setView("forgot");
  }

  if (view === "verify") {
    return (
      <div className="auth__form-wrap">
        <h1 className="display auth__title" id="auth-title">
          Check your email.
        </h1>
        {mode === "signup" ? (
          <p className="lede auth__lede">
            If <strong>{sentTo}</strong> can get a {CODE_LENGTH}-digit code, it&rsquo;s in an email from Superday. Enter
            it to finish creating your account. If you already have an account, sign in instead, or reset your password.
          </p>
        ) : codeState === "sent" ? (
          <p className="lede auth__lede">
            Your account isn&rsquo;t confirmed yet. We asked for a {CODE_LENGTH}-digit code to be emailed to{" "}
            <strong>{sentTo}</strong>. Enter the code from the newest email to finish signing in. If you&rsquo;ve
            confirmed your account since, go back and sign in.
          </p>
        ) : (
          <p className="lede auth__lede">
            Your account isn&rsquo;t confirmed yet. Send a new {CODE_LENGTH}-digit code to <strong>{sentTo}</strong>,
            then enter it here.
          </p>
        )}
        {/* Supabase projects that can't customise their email (new Free-plan projects on the built-in
            sender) send the default Confirm signup email, which has a link instead of a code. Opening it
            confirms the account, but a resent link may not carry a session /auth/callback can use, so
            the copy only promises that signing in works afterwards. */}
        <p className="auth__switch">
          Got a link instead of a code? Open it, then come back here and sign in with your password.
        </p>
        <form className="auth__form" method="post" onSubmit={verifyCode} noValidate aria-labelledby="auth-title">
          <label className="field">
            <span className="field__label">Confirmation code</span>
            <input
              className="input"
              name="code"
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder={"0".repeat(CODE_LENGTH)}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\s/g, ""))}
              aria-invalid={error ? true : undefined}
              required
            />
          </label>
          {error ? (
            <p role="alert" className="auth__error">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="auth__switch">
              {notice}
            </p>
          ) : null}
          <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={pending}>
            {pending ? "Confirming…" : "Confirm"}
          </button>
          <p className="auth__switch">
            No email after a minute? Check spam, or{" "}
            <button className="link-btn" type="button" onClick={resendCode} disabled={pending || resting.has(sentTo)}>
              send a new code
            </button>
            .
          </p>
          <p className="auth__switch">
            {mode === "signin" ? (
              <button
                className="link-btn"
                type="button"
                disabled={pending}
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setView("form");
                }}
              >
                Back to sign in
              </button>
            ) : (
              // The same on every sign-up code view: if the account was never created (or no email
              // came), the student can create it again, and nothing here says which it was.
              <>
                <button
                  className="link-btn"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setView("form");
                  }}
                >
                  Try creating your account again
                </button>
                {" · "}
                <Link href={switchHref("signin", next)}>Go to sign in</Link>
              </>
            )}
          </p>
        </form>
      </div>
    );
  }

  if (view === "sent-reset") {
    return (
      <div className="auth__form-wrap">
        <h1 className="display auth__title" id="auth-title">
          Check your email.
        </h1>
        <p className="lede auth__lede">
          If <strong>{sentTo}</strong> has a Superday account, we sent it a link to choose a new password. It works
          once, in this browser.
        </p>
        <p className="auth__switch">
          {mode === "signin" ? (
            <button className="link-btn" type="button" onClick={() => setView("form")}>
              Go to sign in
            </button>
          ) : (
            <Link href={switchHref("signin", next)}>Go to sign in</Link>
          )}
        </p>
      </div>
    );
  }

  if (view === "forgot") {
    return (
      <div className="auth__form-wrap">
        <h1 className="display auth__title" id="auth-title">
          Reset your password.
        </h1>
        <p className="lede auth__lede">
          Enter your email and we will send you a link to choose a new password. Use this too if you signed up with a
          sign-in code and never set a password.
        </p>
        <form className="auth__form" method="post" onSubmit={sendReset} noValidate aria-labelledby="auth-title">
          <label className="field">
            <span className="field__label">Email</span>
            <input
              className="input"
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={error ? true : undefined}
              required
            />
          </label>
          {error ? (
            <p role="alert" className="auth__error">
              {error}
            </p>
          ) : null}
          <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={pending}>
            {pending ? "Sending…" : "Send reset link"}
          </button>
          <p className="auth__switch">
            <button
              className="link-btn"
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                setView("form");
              }}
            >
              Back to sign in
            </button>
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className="auth__form-wrap">
      <h1 className="display auth__title" id="auth-title">
        {copy.title}
      </h1>
      <p className="lede auth__lede">{copy.lede}</p>

      <form className="auth__form" method="post" onSubmit={submit} noValidate aria-labelledby="auth-title">
        {mode === "signup" ? (
          <label className="field">
            <span className="field__label">Name</span>
            <input
              className="input"
              name="name"
              autoComplete="name"
              placeholder="Your name"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        ) : null}
        <label className="field">
          <span className="field__label">Email</span>
          <input
            className="input"
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={error ? true : undefined}
            required
          />
        </label>
        <label className="field">
          <span className="field__label">Password</span>
          <input
            className="input"
            type="password"
            name="password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            placeholder={mode === "signup" ? `At least ${MIN_PASSWORD_LENGTH} characters` : undefined}
            minLength={mode === "signup" ? MIN_PASSWORD_LENGTH : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error ? true : undefined}
            required
          />
        </label>
        {mode === "signup" ? (
          <div className="field">
            <span className="field__label" aria-hidden="true">
              Cohort
            </span>
            <Select label="Cohort" value={cohort} options={COHORT_OPTIONS} onChange={setCohort} />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="auth__error">
            {error}
          </p>
        ) : null}
        <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={pending}>
          {pending ? copy.pending : copy.submit}
        </button>
        {mode === "signin" ? (
          <p className="auth__switch">
            <button className="link-btn" type="button" onClick={showForgot} disabled={pending}>
              Forgot your password?
            </button>
          </p>
        ) : null}
        <p className="auth__switch">
          {mode === "signin" ? (
            <>
              New to Superday? <Link href={switchHref("signup", next)}>Create an account</Link>
            </>
          ) : (
            <>
              Already have an account? <Link href={switchHref("signin", next)}>Sign in</Link>
            </>
          )}
        </p>
      </form>
    </div>
  );
}
