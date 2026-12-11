import { createBrowserClient } from "@supabase/ssr";

import { supabaseEnv } from "./env";

let client: ReturnType<typeof createBrowserClient> | undefined;

/** Browser Supabase client; the session lives in cookies so the server can read it. */
export function getSupabaseBrowserClient() {
  if (!client) {
    const { url, key } = supabaseEnv();
    client = createBrowserClient(url, key);
  }
  return client;
}
