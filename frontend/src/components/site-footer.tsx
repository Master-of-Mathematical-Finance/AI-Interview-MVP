/* eslint-disable @next/next/no-img-element -- static logo, sized by the prototype's CSS */

import { cacheLife } from "next/cache";

/** Cached for a day so the year can be read during prerendering. */
export async function SiteFooter() {
  "use cache";
  cacheLife("days");
  return (
    <footer className="footer">
      <div className="container footer__simple">
        <div className="footer__bottom">
          <p className="footer__note">
            © {new Date().getFullYear()} Superday. Run by UofT students. Not affiliated with the University of Toronto
            or any employer.
          </p>
          <a
            className="mmf-logo mmf-logo--footer"
            href="https://www.mmf.utoronto.ca/"
            target="_blank"
            rel="noopener noreferrer"
            title="UofT Master of Mathematical Finance"
          >
            <img
              src="/logos/mmf-uoft.png"
              alt="University of Toronto, Master of Mathematical Finance"
              width={1600}
              height={226}
            />
          </a>
        </div>
      </div>
    </footer>
  );
}
