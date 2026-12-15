/* eslint-disable @next/next/no-img-element -- remote photo sized by the prototype's CSS */
import type { Metadata } from "next";
import { Suspense } from "react";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Superday" };

const PHOTO = "https://images.unsplash.com/photo-1759092563766-ebb1ef8259df?auto=format&fit=crop&q=80&w=1000";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Form({ searchParams }: { searchParams: SearchParams }) {
  const { mode, next, error } = await searchParams;
  const authMode = mode === "create" ? "signup" : "signin";
  // key resets the form when switching between sign in and create account.
  return (
    <SignInForm
      key={authMode}
      mode={authMode}
      next={typeof next === "string" ? next : undefined}
      pageError={typeof error === "string" ? error : undefined}
    />
  );
}

export default function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <section className="view" data-view="login">
      <div className="container auth">
        <div className="auth__photo" aria-hidden="true">
          <img src={PHOTO} alt="" />
        </div>
        <Suspense fallback={<div className="auth__form-wrap" />}>
          <Form searchParams={searchParams} />
        </Suspense>
      </div>
    </section>
  );
}
