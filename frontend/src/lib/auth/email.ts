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

/**
 * A local part as RFC 5322 allows it: dot-separated atoms of letters, digits and
 * ``!#$%&'*+/=?^_`{|}~-`` (no leading, trailing or doubled dots), or a quoted string
 * (such as "alice@desk"), as the backend accepts. Unquoted, `,` `(` `)` `<` `>` `;` `:`
 * `[` `]` `"` and `\` are refused.
 */
const ATOM = "[a-z0-9!#$%&'*+/=?^_`{|}~-]+";
const LOCAL_PART = new RegExp(`^(?:${ATOM}(?:\\.${ATOM})*|"(?:[^\\s"\\\\]| |\\\\[^\\t\\r\\n])+")$`);
/**
 * A hostname: two or more dot-separated labels of letters, digits and inner hyphens, ending in a
 * top-level domain of letters (or punycode, xn--).
 */
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;

/** The domain as ASCII (a Unicode one as its punycode, as the URL standard converts it), or null. */
function asciiDomain(domain: string): string | null {
  if (!domain || /[\s%/?#:@[\]\\]/.test(domain)) return null;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return null;
  }
}

export function isAllowedEmail(email: string, domains = allowedEmailDomains()): boolean {
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 1 || !LOCAL_PART.test(normalized.slice(0, at))) return false;
  const domain = asciiDomain(normalized.slice(at + 1));
  if (domain === null || !HOSTNAME.test(domain)) return false;
  return domains.length === 0 || domains.includes(domain);
}

/** What to tell someone whose address `isAllowedEmail` refused. */
export function emailRequirement(domains = allowedEmailDomains()): string {
  return domains.length === 0
    ? "Enter a valid email address."
    : `Use an email address ending in ${domains.map((d) => `@${d}`).join(" or ")}.`;
}
