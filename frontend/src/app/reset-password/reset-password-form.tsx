"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";

import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type AuthError = { message: string; code?: string } | null;

export interface PasswordUpdater {
  updateUser(args: { password: string }): Promise<{ error: AuthError }>;
}

/** Sets a new password for the signed-in student (reached from a password reset email). */
export function ResetPasswordForm({ auth }: { auth?: PasswordUpdater }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setError(null);
    setPending(true);
    try {
      const updater = auth ?? (getSupabaseBrowserClient().auth as unknown as PasswordUpdater);
      const { error: updateError } = await updater.updateUser({ password });
      if (updateError) {
        setPending(false);
        setError(
          updateError.code === "same_password"
            ? "Choose a password different from your current one."
            : updateError.code === "weak_password"
              ? "Choose a stronger password: longer, and not a common one."
              : "We couldn't save your password just now. Wait a minute and try again.",
        );
        return;
      }
    } catch {
      setPending(false);
      setError("We couldn't save your password just now. Wait a minute and try again.");
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <div className="auth__form-wrap">
      <h1 className="display auth__title" id="auth-title">
        Choose a new password.
      </h1>
      <p className="lede auth__lede">You will use it with your email to sign in from now on.</p>
      <form className="auth__form" method="post" onSubmit={submit} noValidate aria-labelledby="auth-title">
        <label className="field">
          <span className="field__label">New password</span>
          <input
            className="input"
            type="password"
            name="new-password"
            autoComplete="new-password"
            placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error ? true : undefined}
            required
          />
        </label>
        <label className="field">
          <span className="field__label">Confirm new password</span>
          <input
            className="input"
            type="password"
            name="confirm-password"
            autoComplete="new-password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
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
          {pending ? "Saving…" : "Save password"}
        </button>
      </form>
    </div>
  );
}
