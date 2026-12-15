import { NextResponse } from "next/server";

import { safeNextPath } from "./routes";

export interface CodeExchanger {
  exchangeCodeForSession(code: string): Promise<{ error: unknown }>;
}

/**
 * Handles the landing URL of links in Supabase's emails (sign-up confirmation, password
 * reset). Supabase has already verified the link; this swaps its one-time `code` for a session
 * cookie, then goes on to `next` (same-site only). A missing or unusable code goes back to
 * sign-in with `error=link`, keeping `next`.
 */
export async function handleAuthCallback(url: URL, getAuth: () => Promise<CodeExchanger>): Promise<NextResponse> {
  const code = url.searchParams.get("code");
  const next = safeNextPath(url.searchParams.get("next"));

  if (code) {
    try {
      const { error } = await (await getAuth()).exchangeCodeForSession(code);
      if (!error) return NextResponse.redirect(new URL(next, url));
    } catch {
      // Treated like an expired link below.
    }
  }

  const signIn = new URL("/sign-in", url);
  signIn.searchParams.set("error", "link");
  if (next !== "/") signIn.searchParams.set("next", next);
  return NextResponse.redirect(signIn);
}
