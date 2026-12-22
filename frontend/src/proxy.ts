import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

import { emailLinkLanding, routeDecision } from "@/lib/auth/routes";
import { supabaseEnv } from "@/lib/supabase/env";

/**
 * Refreshes the Supabase session cookies on every request and keeps signed-out
 * visitors out of app pages. The backend still verifies every API token itself.
 */
export async function proxy(request: NextRequest) {
  const { url, key } = supabaseEnv();
  let response = NextResponse.next({ request });
  // Headers @supabase/ssr hands over with refreshed cookies (Cache-Control: no-store…):
  // a CDN must never cache a response that sets one student's session cookie.
  let cacheHeaders: Record<string, string> = {};

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet, headers) => {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        cacheHeaders = { ...cacheHeaders, ...headers };
        for (const [header, value] of Object.entries(cacheHeaders)) {
          response.headers.set(header, value);
        }
      },
    },
  });

  // getClaims verifies the token signature; never trust getSession() on the server.
  const { data } = await supabase.auth.getClaims();
  const landing = emailLinkLanding(request.nextUrl);
  const decision = landing
    ? ({ type: "redirect", to: landing } as const)
    : routeDecision(request.nextUrl.pathname, Boolean(data?.claims));

  if (decision.type === "redirect") {
    const redirect = NextResponse.redirect(new URL(decision.to, request.url));
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    for (const [header, value] of Object.entries(cacheHeaders)) {
      redirect.headers.set(header, value);
    }
    return redirect;
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|mp3)$).*)"],
};
