/* eslint-disable @next/next/no-img-element -- logos sized by the prototype's CSS */
import { cacheLife } from "next/cache";

import { apiUrl } from "@/lib/api";
import { type CatalogSummary, firmInitial, firmLogo } from "@/lib/bank";

/**
 * Counts and firms for the home page. Public (no sign-in) and the same for everyone,
 * so it is cached and refreshed every few minutes; a failure is cached just as briefly.
 */
export async function loadSummary(): Promise<CatalogSummary | null> {
  "use cache";
  cacheLife("minutes");
  try {
    const response = await fetch(apiUrl("/api/v1/catalog/summary"));
    return response.ok ? ((await response.json()) as CatalogSummary) : null;
  } catch {
    return null;
  }
}

export function FirmMarquee({ firms }: { firms: string[] }) {
  const items = firms.map((name) => {
    const logo = firmLogo(name);
    return (
      <span className="mu-logo" key={name}>
        {logo ? (
          <img className={logo.wide ? "is-wide" : undefined} src={logo.src} alt="" loading="lazy" />
        ) : (
          <span className="mu-logo__mono" aria-hidden="true">
            {firmInitial(name)}
          </span>
        )}
        {name}
      </span>
    );
  });
  return (
    <div className="mu-marquee" id="muMarquee">
      <div className="mu-marquee__track">{items}</div>
      <div className="mu-marquee__track" aria-hidden="true">
        {items}
      </div>
    </div>
  );
}

