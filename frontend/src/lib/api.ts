/** Typed client for the Superday FastAPI backend. */

export class ApiError extends Error {
  readonly name = "ApiError";

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Where the backend is. "/" means this site itself, which sends `/api/…` to it (vercel.json):
 * the page's own address in a browser, and the address Vercel gives our server at run time.
 */
function apiBase(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL ?? "";
  if (configured !== "/") return configured;
  if (typeof window !== "undefined") return window.location.origin;
  if (!process.env.BACKEND_URL) {
    throw new Error("BACKEND_URL is not set. The host sets it at run time (vercel.json), not during a build.");
  }
  return process.env.BACKEND_URL;
}

export function apiUrl(path: string, baseUrl = apiBase()): string {
  if (!baseUrl) {
    throw new Error("NEXT_PUBLIC_API_URL is not set. Copy frontend/.env.example to .env.local.");
  }
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export interface ApiFetchOptions extends RequestInit {
  /** Supabase access token, sent as `Authorization: Bearer`. */
  accessToken?: string;
}

export async function apiFetch<T = unknown>(
  path: string,
  { accessToken, headers, ...init }: ApiFetchOptions = {},
): Promise<T> {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("Accept", "application/json");
  if (init.body !== undefined && !requestHeaders.has("Content-Type")) {
    requestHeaders.set("Content-Type", "application/json");
  }
  if (accessToken) {
    requestHeaders.set("Authorization", `Bearer ${accessToken}`);
  }

  const response = await fetch(apiUrl(path), { ...init, headers: requestHeaders });
  const text = await response.text();
  const data: unknown = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data && typeof data.detail === "string"
        ? data.detail
        : `Request failed with status ${response.status}`;
    throw new ApiError(response.status, detail);
  }

  return data as T;
}
