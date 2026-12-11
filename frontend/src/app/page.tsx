import Link from "next/link";

import { AppHeader } from "@/components/app-header";
import { TopicLegend } from "@/components/topic-legend";

const STEPS = [
  {
    title: "Pick a track",
    body: "Trading, quant research, risk or structuring. Each track draws on the questions those desks actually ask.",
  },
  {
    title: "Answer out loud",
    body: "A voice interviewer asks, listens and follows up on what you said, the way a real superday panel does.",
  },
  {
    title: "See what to fix",
    body: "Every interview is scored topic by topic, with specific next steps and your progress over time.",
  },
];

export default function Home() {
  return (
    <>
      <AppHeader>
        <Link href="/sign-in" className="button button--on-ink">
          Sign in
        </Link>
      </AppHeader>
      <main className="landing">
        <section className="hero" aria-labelledby="home-title">
          <p className="eyebrow">UofT Master of Mathematical Finance</p>
          <h1 id="home-title" className="hero__title">
            Superday
          </h1>
          <p className="hero__tagline">Rehearse the final round before it happens.</p>
          <p className="hero__lede">
            Quant interview practice for students in the UofT Master of Mathematical Finance
            program. Answer out loud to an AI interviewer, then see what to fix, topic by topic.
          </p>
          <div className="hero__actions">
            <Link href="/sign-in" className="button button--primary button--large">
              Sign in with your UofT email
            </Link>
          </div>
        </section>

        <section className="steps" aria-labelledby="steps-title">
          <h2 id="steps-title" className="visually-hidden">
            How it works
          </h2>
          <ol className="steps__list">
            {STEPS.map((step, index) => (
              <li key={step.title} className="step">
                <span className="step__index" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h3 className="step__title">{step.title}</h3>
                <p className="step__body">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="landing__topics" aria-label="Topics">
          <TopicLegend />
        </section>
      </main>
    </>
  );
}
