import { type CookieOptions, createServerClient } from "@supabase/ssr";
import type { NextRequest } from "next/server";

import { handleAuthCallback } from "@/lib/auth/callback";
import { supabaseEnv } from "@/lib/supabase/env";

type PendingCookie = { name: string; value: string; options: CookieOptions };

/**
 * Landing page for links in Supabase's emails: see `handleAuthCallback`. The session cookies
 * Supabase writes are set on the redirect itself (the pending-cookies pattern in @supabase/ssr's
 * README), so the page it lands on is signed in.
 */
export async function GET(request: NextRequest) {
  const cookies: PendingCookie[] = [];
  const headers: Record<string, string> = {};
  const response = await handleAuthCallback(request.nextUrl, async () => {
    const { url, key } = supabaseEnv();
    return createServerClient(url, key, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet, cacheHeaders) => {
          cookies.push(...cookiesToSet);
          Object.assign(headers, cacheHeaders);
        },
      },
    }).auth;
  });
  for (const { name, value, options } of cookies) response.cookies.set(name, value, options);
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}
