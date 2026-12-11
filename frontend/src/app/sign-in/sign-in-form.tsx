"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

import { isAllowedEmail } from "@/lib/auth/email";
import { safeNextPath } from "@/lib/auth/routes";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthError = { message: string } | null;

export interface OtpAuth {
  signInWithOtp(args: {
    email: string;
    options: { shouldCreateUser: boolean };
  }): Promise<{ error: AuthError }>;
  verifyOtp(args: { email: string; token: string; type: "email" }): Promise<{ error: AuthError }>;
}

interface SignInFormProps {
  /** Injected in tests; defaults to the browser Supabase client. */
  auth?: OtpAuth;
}

/** Where to go after sign-in: the `next` query parameter, if it is a same-site path. */
function destination(): string {
  return safeNextPath(new URLSearchParams(window.location.search).get("next"));
}

export function SignInForm({ auth }: SignInFormProps) {
  const router = useRouter();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const getAuth = () => auth ?? (getSupabaseBrowserClient().auth as unknown as OtpAuth);

  async function sendCode(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!isAllowedEmail(address)) {
      setError("Use your University of Toronto email (@mail.utoronto.ca or @utoronto.ca).");
      return;
    }
    setError(null);
    setPending(true);
    const { error: sendError } = await getAuth().signInWithOtp({
      email: address,
      options: { shouldCreateUser: true },
    });
    setPending(false);
    if (sendError) {
      setError("We couldn't send a code just now. Wait a minute and try again.");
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
    <p role="alert" className="form-error">
      {error}
    </p>
  ) : null;

  if (step === "email") {
    return (
      <form className="form" onSubmit={sendCode} noValidate>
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
        {errorMessage}
        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? "Sending code…" : "Send sign-in code"}
        </button>
      </form>
    );
  }

  return (
    <form className="form" onSubmit={verifyCode} noValidate>
      <p className="form-note">
        We sent a 6-digit code to <strong>{email}</strong>. It expires in 10 minutes.
      </p>
      <label className="field">
        <span className="field__label">Sign-in code</span>
        <input
          className="input input--code"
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
      <button className="button button--primary" type="submit" disabled={pending || !code.trim()}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
      <button
        className="button button--quiet"
        type="button"
        onClick={() => {
          setStep("email");
          setError(null);
        }}
      >
        Use a different email
      </button>
    </form>
  );
}
