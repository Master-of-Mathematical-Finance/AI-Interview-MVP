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

const AUTH_CALLBACK = "/auth/callback";
/** Supabase's PKCE auth codes are UUIDs. */
const AUTH_CODE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Supabase Auth error codes an email link can come back with, even without a description. */
const LINK_ERROR_CODES = new Set([
  "otp_expired",
  "otp_disabled",
  "flow_state_expired",
  "flow_state_not_found",
  "bad_code_verifier",
]);

/**
 * Where to send an email link that landed somewhere other than /auth/callback, or null to carry on.
 * Supabase falls back to the site URL (usually "/") when the redirect it was given isn't allow-listed,
 * e.g. when the app was opened at the Network address `next dev` prints. A `?code=` there is still a
 * usable one-time code, so it goes on to /auth/callback with the page it landed on as `next`. An
 * `?error_code=` (such as `otp_expired`: the link was already used or is too old) goes to sign-in,
 * which explains it.
 */
export function emailLinkLanding(url: URL): string | null {
  if (url.pathname === AUTH_CALLBACK) return null;
  // Only Supabase's own shapes count, so other pages keep their query strings. An error wins over
  // a code: Supabase reports a used or expired link with error, error_code and error_description.
  const params = url.searchParams;
  const errorCode = params.get("error_code");
  if (errorCode && (LINK_ERROR_CODES.has(errorCode) || params.has("error_description"))) {
    return "/sign-in?error=link";
  }
  const code = params.get("code");
  if (code && AUTH_CODE.test(code)) {
    const params = new URLSearchParams({ code, next: safeNextPath(url.pathname) });
    return `${AUTH_CALLBACK}?${params.toString()}`;
  }
  return null;
}
