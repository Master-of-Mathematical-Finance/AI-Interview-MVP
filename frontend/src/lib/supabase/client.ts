import { createBrowserClient } from "@supabase/ssr";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";

import { keepOpenAIKeyFor, signInOf } from "@/lib/openai-key";

import { supabaseEnv } from "./env";

let client: ReturnType<typeof createBrowserClient> | undefined;

/** Browser Supabase client; the session lives in cookies so the server can read it. */
export function getSupabaseBrowserClient() {
  if (!client) {
    const { url, key } = supabaseEnv();
    client = createBrowserClient(url, key, { global: { fetch: supabaseFetch } });
    // Also told of a sign-out or sign-in in another tab, so no student is left with another's key.
    const { auth } = client;
    auth.onAuthStateChange((event: AuthChangeEvent, session: Session | null) => {
      if (event === "SIGNED_OUT") keepOpenAIKeyFor(null);
      else if (session) keepOpenAIKeyFor(signInOf(session.access_token));
      // Either signed out while this tab was elsewhere, or the session couldn't be
      // refreshed (offline), which is an error. Asked outside this callback, which holds the auth lock.
      else
        setTimeout(async () => {
          const { data, error } = await auth.getSession();
          if (!data.session && !error) keepOpenAIKeyFor(null);
        });
    });
  }
  return client;
}

// The auth form SDK has no signal parameter. Use one deadline at the transport layer so the
// request is aborted before the form receives an error, even if fetch ignores cancellation.
export async function supabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
  if (
    !/\/auth\/v1\/(resend|verify|signup|recover)$/.test(target.pathname) &&
    !(target.pathname.endsWith("/auth/v1/token") && target.searchParams.get("grant_type") === "password")
  )
    return fetch(input, init);
  const controller = new AbortController();
  const caller = init?.signal ?? (input instanceof Request ? input.signal : null);
  const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Auth request timed out"));
      }, 15_000);
    });
    // Include reading the body. Fetch alone resolves as soon as response headers arrive.
    const request = async () => {
      const response = await fetch(input, { ...init, signal });
      if (response.body) await response.clone().arrayBuffer();
      return response;
    };
    return await Promise.race([request(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
