import type { Metadata } from "next";

import { AppHeader } from "@/components/app-header";
import { TopicLegend } from "@/components/topic-legend";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Superday" };

export default function SignInPage() {
  return (
    <>
      <AppHeader />
      <main className="page page--narrow page--auth">
        <section className="panel panel--raised" aria-labelledby="sign-in-title">
          <p className="eyebrow">UofT MMF students</p>
          <h1 id="sign-in-title">Sign in</h1>
          <p className="lede">
            Practise quant interviews out loud and see exactly what to fix. For students in the
            UofT Master of Mathematical Finance program.
          </p>
          <SignInForm />
        </section>
        <TopicLegend />
      </main>
    </>
  );
}
