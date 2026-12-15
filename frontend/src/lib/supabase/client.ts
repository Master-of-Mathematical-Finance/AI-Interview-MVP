import { createBrowserClient } from "@supabase/ssr";

import { supabaseEnv } from "./env";

let client: ReturnType<typeof createBrowserClient> | undefined;

/** Browser Supabase client; the session lives in cookies so the server can read it. */
export function getSupabaseBrowserClient() {
  if (!client) {
    const { url, key } = supabaseEnv();
    client = createBrowserClient(url, key, {
      global: {
        // auth.resend has no signal parameter. Bound just that request at the transport layer.
        fetch(input, init) {
          const target = new URL(input instanceof Request ? input.url : String(input), url);
          if (target.pathname !== "/auth/v1/resend") return fetch(input, init);
          const deadline = AbortSignal.timeout(15_000);
          const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
          return fetch(input, { ...init, signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
        },
      },
    });
  }
  return client;
}
