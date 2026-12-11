import Link from "next/link";

import { AppHeader } from "@/components/app-header";
import { TopicLegend } from "@/components/topic-legend";

export default function Home() {
  return (
    <>
      <AppHeader>
        <Link href="/sign-in" className="button button--on-ink">
          Sign in
        </Link>
      </AppHeader>
      <main className="page page--narrow">
        <section className="panel" aria-labelledby="home-title">
          <h1 id="home-title">Superday</h1>
          <p className="lede">
            Quant interview practice for students in the UofT Master of Mathematical Finance
            program. Answer out loud to an AI interviewer, then see what to fix, topic by topic.
          </p>
          <Link href="/sign-in" className="button button--primary">
            Sign in with your UofT email
          </Link>
        </section>
        <TopicLegend />
      </main>
    </>
  );
}
