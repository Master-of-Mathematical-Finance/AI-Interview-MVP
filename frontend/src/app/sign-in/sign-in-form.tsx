"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

import { Select } from "@/components/ui/select";
import { isAllowedEmail } from "@/lib/auth/email";
import { safeNextPath } from "@/lib/auth/routes";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthError = { message: string; code?: string } | null;

export interface OtpAuth {
  signInWithOtp(args: {
    email: string;
    options: { shouldCreateUser: boolean; data?: Record<string, string> };
  }): Promise<{ error: AuthError }>;
  verifyOtp(args: { email: string; token: string; type: "email" }): Promise<{ error: AuthError }>;
}

export type AuthMode = "signin" | "signup";

export const COHORTS = ["MMF ’27", "MMF ’26", "MMF ’28", "Other"] as const;
const COHORT_OPTIONS = COHORTS.map((c) => ({ value: c, label: c }));

const COPY = {
  signin: {
    title: "Welcome back.",
    lede: "Sign in to see your solved questions, saved questions and mock interview scores.",
    submit: "Send sign-in code",
  },
  signup: {
    title: "Create your account.",
    lede: "Track what you have solved, save questions for later and keep your mock interview scores.",
    submit: "Create account",
  },
} as const;

interface SignInFormProps {
  mode?: AuthMode;
  /** The `next` query parameter, carried over to the other mode's link. */
  next?: string;
  /** Injected in tests; defaults to the browser Supabase client. */
  auth?: OtpAuth;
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

/** Supabase answers this way when shouldCreateUser is false and the email is unknown. */
function isUnknownAccount(error: NonNullable<AuthError>): boolean {
  return error.code === "otp_disabled" || /signups? not allowed/i.test(error.message);
}

export function SignInForm({ mode = "signin", next, auth }: SignInFormProps) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [cohort, setCohort] = useState<string>(COHORTS[0]);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const copy = COPY[mode];

  const getAuth = () => auth ?? (getSupabaseBrowserClient().auth as unknown as OtpAuth);

  async function sendCode(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    const displayName = name.trim();
    if (mode === "signup" && !displayName) {
      setError("Enter your name.");
      return;
    }
    if (!isAllowedEmail(address)) {
      setError("Use your University of Toronto email (@mail.utoronto.ca or @utoronto.ca).");
      return;
    }
    setError(null);
    setPending(true);
    const { error: sendError } = await getAuth().signInWithOtp({
      email: address,
      options:
        mode === "signup"
          ? { shouldCreateUser: true, data: { display_name: displayName, cohort } }
          : { shouldCreateUser: false },
    });
    setPending(false);
    if (sendError) {
      setError(
        mode === "signin" && isUnknownAccount(sendError)
          ? "We could not find an account with that email. Create one instead."
          : "We couldn't send a code just now. Wait a minute and try again.",
      );
      return;
    }
    setEmail(address);
    setCode("");
    setStep("code");
  }

  async function verifyCode(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    const { error: verifyError } = await getAuth().verifyOtp({
      email,
      token: code.trim(),
      type: "email",
    });
    if (verifyError) {
      setPending(false);
      setError("That code is wrong or has expired. Check the latest email, or send a new code.");
      return;
    }
    router.replace(destination());
    router.refresh();
  }

  const errorMessage = error ? (
    <p role="alert" className="auth__error">
      {error}
    </p>
  ) : null;

  return (
    <div className="auth__form-wrap">
      <h1 className="display auth__title" id="auth-title">
        {step === "code" ? "Check your email." : copy.title}
      </h1>
      <p className="lede auth__lede">
        {step === "code" ? (
          <>
            We sent a 6-digit code to <strong>{email}</strong>. It expires in 10 minutes.
          </>
        ) : (
          copy.lede
        )}
      </p>

      {step === "email" ? (
        <form className="auth__form" onSubmit={sendCode} noValidate aria-labelledby="auth-title">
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
            <span className="field__label">UofT email</span>
            <input
              className="input"
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@mail.utoronto.ca"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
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
          {errorMessage}
          <button className="btn btn--primary btn--lg auth__submit" type="submit" disabled={pending}>
            {pending ? "Sending code…" : copy.submit}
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
      ) : (
        <form className="auth__form" onSubmit={verifyCode} noValidate aria-labelledby="auth-title">
          <label className="field">
            <span className="field__label">Sign-in code</span>
            <input
              className="input"
              name="code"
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={10}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              aria-invalid={error ? true : undefined}
              required
            />
          </label>
          {errorMessage}
          <button
            className="btn btn--primary btn--lg auth__submit"
            type="submit"
            disabled={pending || !code.trim()}
          >
            {pending ? "Signing in…" : "Sign in"}
          </button>
          <p className="auth__switch">
            <button
              className="link-btn"
              type="button"
              onClick={() => {
                setStep("email");
                setError(null);
              }}
            >
              Use a different email
            </button>
          </p>
        </form>
      )}
    </div>
  );
}
