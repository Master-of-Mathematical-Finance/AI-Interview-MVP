import type { NextRequest } from "next/server";

import { handleAuthCallback } from "@/lib/auth/callback";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/** Landing page for links in Supabase's emails: see `handleAuthCallback`. */
export async function GET(request: NextRequest) {
  return handleAuthCallback(request.nextUrl, async () => (await getSupabaseServerClient()).auth);
}
