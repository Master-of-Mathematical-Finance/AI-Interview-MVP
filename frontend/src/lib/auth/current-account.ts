import { connection } from "next/server";

import type { Account } from "@/components/site-nav";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/** The signed-in student, from the verified session cookie (null when signed out). */
export async function currentAccount(): Promise<Account | null> {
  // getClaims checks the token's expiry against the clock. With Cache Components,
  // the clock may only be read at request time, so wait for the request first.
  await connection();
  try {
    const supabase = await getSupabaseServerClient();
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (!claims || typeof claims.email !== "string") return null;
    const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>;
    const name = typeof metadata.display_name === "string" ? metadata.display_name : null;
    return { name, email: claims.email };
  } catch {
    return null;
  }
}
