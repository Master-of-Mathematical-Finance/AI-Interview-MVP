"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

import { Select } from "@/components/ui/select";
import { emailRequirement, isAllowedEmail } from "@/lib/auth/email";
import { safeNextPath } from "@/lib/auth/routes";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthError = { message: string; code?: string } | null;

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
}

export type AuthMode = "signin" | "signup";

export const COHORTS = ["MMF ’27", "MMF ’26", "MMF ’28", "Other"] as const;
const COHORT_OPTIONS = COHORTS.map((c) => ({ value: c, label: c }));

export const MIN_PASSWORD_LENGTH = 8;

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

const ACCOUNT_EXISTS = "An account with this email already exists. Sign in instead.";

interface SignInFormProps {
  mode?: AuthMode;
  /** The `next` query parameter, carried over to the other mode's link. */
  next?: string;
  /** True when the student arrives from the link in the confirmation email. */
  confirmed?: boolean;
  /** Injected in tests; defaults to the browser Supabase client. */
  auth?: PasswordAuth;
}

/** Where to go after sign-in: the `next` query parameter, if it is a same-site path. */
function destination(): string {
  return safeNextPath(new URLSearchParams(window.location.search).get("next"));
}

/** Keeps `?next=` when switching between sign in and create account. */
export function switchHref(mode: AuthMode, next?: string): string {
  const params = new URLSearchParams();
  if (mode === "signup") params.set("mode", "create");
  if (next) params.set("next", next);
  const query = params.toString();
  return query ? `/sign-in?${query}` : "/sign-in";
}

/** Where the confirmation email's link lands: the sign-in page, keeping `next`. */
function confirmationRedirect(next?: string): string {
  const params = new URLSearchParams({ confirmed: "1" });
  if (next) params.set("next", next);
  return `${window.location.origin}/sign-in?${params.toString()}`;
}

function signInErrorMessage(error: NonNullable<AuthError>): string {
  if (error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message)) {
    return "Confirm your email first: open the link we sent you, then sign in.";
  }
  if (error.code === "invalid_credentials" || /invalid login credentials/i.test(error.message)) {
    return "That email and password don't match. Check them and try again.";
  }
  return "We couldn't sign you in just now. Wait a minute and try again.";
}

function signUpErrorMessage(error: NonNullable<AuthError>): string {
  if (error.code === "user_already_exists" || /already registered/i.test(error.message)) {
    return ACCOUNT_EXISTS;
  }
  if (error.code === "weak_password") {
    return "Choose a stronger password: longer, and not a common one.";
  }
  if (error.code?.startsWith("over_") || /rate limit/i.test(error.message)) {
    return "Too many sign-up emails were sent just now. Wait a while and try again.";
  }
  return "We couldn't create your account just now. Wait a minute and try again.";
}

export function SignInForm({ mode = "signin", next, confirmed = false, auth }: SignInFormProps) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [cohort, setCohort] = useState<string>(COHORTS[0]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** Set once sign-up succeeds but Supabase wants the email confirmed first. */
  const [awaitingConfirmation, setAwaitingConfirmation] = useState<string | null>(null);
  const copy = COPY[mode];

  const getAuth = () => auth ?? (getSupabaseBrowserClient().auth as unknown as PasswordAuth);

  function enterApp() {
    router.replace(destination());
    router.refresh();
  }

  async function submit(event: FormEvent) {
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
      options: { data: { display_name: displayName, cohort }, emailRedirectTo: confirmationRedirect(next) },
    });
    setPending(false);
    if (signUpError) {
      setError(signUpErrorMessage(signUpError));
      return;
    }
    if (data.session) {
      // "Confirm email" is off in Supabase: the account is ready.
      setPending(true);
      enterApp();
      return;
    }
    // With "Confirm email" on, Supabase hides existing accounts behind a user with no identities.
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      setError(ACCOUNT_EXISTS);
      return;
    }
    setPassword("");
    setAwaitingConfirmation(address);
  }

  if (awaitingConfirmation) {
    return (
      <div className="auth__form-wrap">
        <h1 className="display auth__title" id="auth-title">
          Check your email.
        </h1>
        <p className="lede auth__lede">
          We sent a confirmation link to <strong>{awaitingConfirmation}</strong>. Open it, then come back and sign in
          with your password.
        </p>
        <p className="auth__switch">
          <Link href={switchHref("signin", next)}>Go to sign in</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="auth__form-wrap">
      <h1 className="display auth__title" id="auth-title">
        {copy.title}
      </h1>
      <p className="lede auth__lede">
        {mode === "signin" && confirmed ? "Your email is confirmed. Sign in to continue." : copy.lede}
      </p>

      <form className="auth__form" onSubmit={submit} noValidate aria-labelledby="auth-title">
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
