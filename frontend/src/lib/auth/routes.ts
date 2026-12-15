export const HOME_AFTER_SIGN_IN = "/";
// /auth/callback must be public: email links land there before a session exists.
const PUBLIC_PATHS = new Set(["/", "/sign-in", "/auth/callback"]);

export type RouteDecision = { type: "next" } | { type: "redirect"; to: string };

export function routeDecision(pathname: string, isSignedIn: boolean): RouteDecision {
  if (pathname === "/sign-in" && isSignedIn) {
    return { type: "redirect", to: HOME_AFTER_SIGN_IN };
  }
  if (PUBLIC_PATHS.has(pathname) || isSignedIn) {
    return { type: "next" };
  }
  return { type: "redirect", to: `/sign-in?next=${encodeURIComponent(pathname)}` };
}

/** Only same-site paths are allowed as post-sign-in destinations (no open redirects). */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return HOME_AFTER_SIGN_IN;
  }
  return next;
}
