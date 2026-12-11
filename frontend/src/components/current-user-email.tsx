import { getSupabaseServerClient } from "@/lib/supabase/server";

/** Reads the verified email from the session cookie; render inside <Suspense>. */
export async function CurrentUserEmail() {
  const supabase = await getSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const email = data?.claims?.email;
  return typeof email === "string" ? <span className="app-header__user">{email}</span> : null;
}
