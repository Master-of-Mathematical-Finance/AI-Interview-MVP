const DEFAULT_DOMAINS = "mail.utoronto.ca,utoronto.ca";

export function allowedEmailDomains(
  configured = process.env.NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS ?? DEFAULT_DOMAINS,
): string[] {
  return configured
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}

/** Exact match on the part after "@", so look-alike domains are rejected. */
export function isAllowedEmail(email: string, domains = allowedEmailDomains()): boolean {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at <= 0 || at === normalized.length - 1) return false;
  return domains.includes(normalized.slice(at + 1));
}
