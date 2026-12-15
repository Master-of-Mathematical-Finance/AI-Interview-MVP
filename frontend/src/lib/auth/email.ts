/**
 * Optional allow-list of email domains, comma-separated in NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS
 * (e.g. "mail.utoronto.ca,utoronto.ca"). Empty, the default, accepts any email address.
 */
export function allowedEmailDomains(configured = process.env.NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS ?? ""): string[] {
  return configured
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}

/** A local part, one "@", and two or more nonempty dot-separated domain labels, with no spaces. */
const WELL_FORMED = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export function isAllowedEmail(email: string, domains = allowedEmailDomains()): boolean {
  const normalized = email.trim().toLowerCase();
  if (!WELL_FORMED.test(normalized)) return false;
  return domains.length === 0 || domains.includes(normalized.slice(normalized.lastIndexOf("@") + 1));
}

/** What to tell someone whose address `isAllowedEmail` refused. */
export function emailRequirement(domains = allowedEmailDomains()): string {
  return domains.length === 0
    ? "Enter a valid email address."
    : `Use an email address ending in ${domains.map((d) => `@${d}`).join(" or ")}.`;
}
