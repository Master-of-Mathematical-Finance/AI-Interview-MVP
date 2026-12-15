/* eslint-disable @next/next/no-img-element -- remote photos sized by the prototype's CSS */
import { EmailLinkError } from "./email-link-error";
import Link from "next/link";

import { Icon } from "@/components/ui/icons";
import { WordRotate } from "@/components/word-rotate";
import { FirmMarquee, loadSummary } from "@/components/firm-marquee";

const ROTATING = ["quant", "trading", "risk", "research"];

export default async function Home() {
  const summary = await loadSummary();
  return (
    <section className="view" data-view="home">
      <EmailLinkError />
      <div className="home-first">
        <div className="container home-hero">
          <div className="home-hero__copy">
            <h1 className="display home-hero__title">
              Get the <WordRotate words={ROTATING} /> offer.
            </h1>
            <p className="lede">
              Real interview questions, classic brain teasers and an AI mock interviewer, from UofT MMF students.
            </p>
            <div className="hero__ctas">
              <Link className="btn btn--lg mu-rainbow" href="/interview">
                <Icon name="mic" /> <span>Start a mock interview</span>
              </Link>
              <Link className="btn btn--ghost btn--lg mu-hover-btn" href="/questions">
                Browse questions <Icon name="arrow-right" />
              </Link>
            </div>
          </div>
        </div>

        {summary && summary.firms.length > 0 && (
          <div className="container mu-marquee-wrap">
            <p className="mu-marquee-wrap__label">Questions reported from interviews at</p>
            <FirmMarquee firms={summary.firms} />
          </div>
        )}
      </div>

      <div className="container section section--tight">
        <div className="bento">
          <Link className="bento-card" href="/interview">
            <img
              src="https://images.unsplash.com/photo-1517502884422-41eaead166d4?auto=format&fit=crop&q=80&w=1000"
              alt="An empty interview room"
              loading="lazy"
            />
            <div className="bento-card__body">
              <h3>Mock interview</h3>
              <p>Answer out loud. Get scored on the key points.</p>
              <span className="bento-card__cta">
                Start an interview <Icon name="arrow-right" />
              </span>
            </div>
          </Link>
          <Link className="bento-card" href="/questions">
            <img
              src="https://images.unsplash.com/photo-1635372722656-389f87a941b7?auto=format&fit=crop&q=80&w=1000"
              alt="A chalkboard full of equations"
              loading="lazy"
            />
            <div className="bento-card__body">
              <h3>Interview questions</h3>
              <p>{summary && <b>{summary.interview_questions}</b>} questions reported by MMF students.</p>
              <span className="bento-card__cta">
                Browse questions <Icon name="arrow-right" />
              </span>
            </div>
          </Link>
          <Link className="bento-card" href="/brainteasers">
            <img
              src="https://images.unsplash.com/photo-1586165368502-1bad197a6461?auto=format&fit=crop&q=80&w=900"
              alt=""
              loading="lazy"
            />
            <div className="bento-card__body">
              <h3>Brain teasers</h3>
              <p>{summary && <b>{summary.brain_teasers}</b>} classics, with hints and solutions.</p>
              <span className="bento-card__cta">
                Try one <Icon name="arrow-right" />
              </span>
            </div>
          </Link>
        </div>
      </div>

      <div className="container section">
        <div className="home-cta">
          <p>
            <b>Just finished an interview?</b> Add the questions you were asked.
          </p>
          <Link className="btn btn--ghost mu-hover-btn" href="/contribute">
            Add a question <Icon name="arrow-right" />
          </Link>
        </div>
      </div>
    </section>
  );
}
