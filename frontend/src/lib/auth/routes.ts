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

// Any origin works: a path is same-site when it resolves to the origin it was resolved against.
const PROBE_ORIGIN = "https://superday.invalid";

/**
 * Only same-site paths are allowed as post-sign-in destinations (no open redirects). Browsers drop
 * tabs and newlines before they parse a URL, so `/<TAB>/evil.com` would be `//evil.com`: a path
 * with any control character is refused, and so is one that resolves to another origin.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (
    !next ||
    !next.startsWith("/") ||
    next.startsWith("//") ||
    next.startsWith("/\\") ||
    /[\u0000-\u001f\u007f]/.test(next) ||
    new URL(next, PROBE_ORIGIN).origin !== PROBE_ORIGIN
  ) {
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

export function emailLinkError(params: URLSearchParams): string | null {
  const errorCode = params.get("error_code");
  return errorCode && LINK_ERROR_CODES.has(errorCode) ? "/sign-in?error=link" : null;
}

/** Where Supabase sends an email link whose redirect isn't allow-listed: the project's site URL. */
const SITE_URL_PATH = "/";

/**
 * Where to send an email link that landed on the site URL instead of /auth/callback, or null to
 * carry on. Supabase falls back to the site URL ("/") when the redirect it was given isn't
 * allow-listed, e.g. when the app was opened at the Network address `next dev` prints. A UUID
 * `?code=` there is still a usable one-time code, so it goes on to /auth/callback. A Supabase link
 * error code (such as `otp_expired`: the link was already used or is too old) goes to sign-in,
 * which explains it. Supabase never falls back anywhere else, so every other page keeps its own
 * `code` and `error_code` parameters.
 */
export function emailLinkLanding(url: URL): string | null {
  if (url.pathname !== SITE_URL_PATH) return null;
  // An error wins over a code: Supabase reports a used or expired link with its error code.
  const params = url.searchParams;
  const error = emailLinkError(params);
  if (error) return error;
  const code = params.get("code");
  if (code && AUTH_CODE.test(code)) {
    const params = new URLSearchParams({ code, next: SITE_URL_PATH });
    return `${AUTH_CALLBACK}?${params.toString()}`;
  }
  return null;
}
