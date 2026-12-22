/** An access token of the sign-in `signIn`, as Supabase issues them (unsigned). */
export function fakeToken(signIn: string, issued = 1): string {
  const claims = btoa(JSON.stringify({ sub: "ada", session_id: signIn, iat: issued }));
  return `header.${claims.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.signature`;
}
