import Link from "next/link";
import { Suspense } from "react";

import { AppNav, AppNavLinks } from "./app-nav";
import { CurrentUserEmail } from "./current-user-email";
import { SignOutButton } from "./sign-out-button";
import { TopicStrip } from "./topic-strip";

/**
 * The ink shell. `signedIn` adds the main navigation and account actions;
 * otherwise `children` fill the actions area (e.g. a sign-in link).
 */
export function AppHeader({ children, signedIn = false }: { children?: React.ReactNode; signedIn?: boolean }) {
  return (
    <header className="app-header">
      <div className="app-header__inner">
        <div className="app-header__start">
          <Link href="/" className="wordmark">
            <span className="wordmark__mark" aria-hidden="true">
              S
            </span>
            Superday
          </Link>
          {signedIn && (
            <Suspense fallback={<AppNavLinks current={null} />}>
              <AppNav />
            </Suspense>
          )}
        </div>
        {signedIn ? (
          <div className="app-header__actions">
            <Suspense fallback={null}>
              <CurrentUserEmail />
            </Suspense>
            <SignOutButton />
          </div>
        ) : children ? (
          <div className="app-header__actions">{children}</div>
        ) : null}
      </div>
      <TopicStrip />
    </header>
  );
}
