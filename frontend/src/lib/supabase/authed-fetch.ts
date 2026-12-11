import { ApiError, apiFetch, type ApiFetchOptions } from "@/lib/api";

import { getSupabaseBrowserClient } from "./client";

interface SessionSource {
  auth: {
    getSession(): Promise<{ data: { session: { access_token: string } | null } }>;
  };
}

/** Calls the Superday API as the signed-in user. */
export async function authedApiFetch<T = unknown>(
  path: string,
  init: Omit<ApiFetchOptions, "accessToken"> = {},
  client: SessionSource = getSupabaseBrowserClient(),
): Promise<T> {
  const { data } = await client.auth.getSession();
  const accessToken = data.session?.access_token;
  if (!accessToken) {
    throw new ApiError(401, "You are signed out. Sign in again to continue.");
  }
  return apiFetch<T>(path, { ...init, accessToken });
}
