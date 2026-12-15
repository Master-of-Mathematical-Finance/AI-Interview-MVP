import type { Metadata } from "next";

import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = { title: "New password · Superday" };

/** Reached signed in, through the link in a password reset email (see /auth/callback). */
export default function ResetPasswordPage() {
  return (
    <section className="view" data-view="login">
      <div className="container auth">
        <ResetPasswordForm />
      </div>
    </section>
  );
}
