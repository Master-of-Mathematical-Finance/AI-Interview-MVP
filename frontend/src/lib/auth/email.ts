/**
 * Optional allow-list of email domains, comma-separated in NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS
 * (e.g. "mail.utoronto.ca,utoronto.ca"). Empty, the default, accepts any email address.
 */
export function allowedEmailDomains(configured = process.env.NEXT_PUBLIC_ALLOWED_EMAIL_DOMAINS ?? ""): string[] {
  return (
    configured
      .split(",")
      .map((domain) => domain.trim())
      .filter(Boolean)
      // Compared as the address's domain is: a Unicode entry as its punycode.
      .map((domain) => asciiDomain(domain) ?? domain.toLowerCase())
  );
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

/**
 * The domain as lower-case ASCII (a Unicode one as its punycode, as the URL standard converts it),
 * or null. Pass it as typed: `toLowerCase` first could change it (a capital sigma can become ς).
 */
function asciiDomain(domain: string): string | null {
  // Characters the conversion would drop unseen (a soft hyphen, a zero-width space) are refused,
  // so a look-alike of an allowed domain can't pass as it.
  if (!domain || /[\s%/?#:@[\]\\]|\p{Default_Ignorable_Code_Point}/u.test(domain)) return null;
  try {
    return new URL(`http://${domain}`).hostname;
  } catch {
    return null;
  }
}

/**
 * The address as it is checked and sent to Supabase (trimmed, lower-case, its domain as
 * punycode), or null if it isn't a valid address on an allowed domain.
 */
export function normalizedEmail(email: string, domains = allowedEmailDomains()): string | null {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  const localPart = trimmed.slice(0, Math.max(at, 0)).toLowerCase();
  if (!LOCAL_PART.test(localPart)) return null;
  const domain = asciiDomain(trimmed.slice(at + 1));
  if (domain === null || !HOSTNAME.test(domain)) return null;
  if (domains.length > 0 && !domains.includes(domain)) return null;
  return `${localPart}@${domain}`;
}

export function isAllowedEmail(email: string, domains = allowedEmailDomains()): boolean {
  return normalizedEmail(email, domains) !== null;
}

/** What to tell someone whose address `isAllowedEmail` refused. */
export function emailRequirement(domains = allowedEmailDomains()): string {
  return domains.length === 0
    ? "Enter a valid email address."
    : `Use an email address ending in ${domains.map((d) => `@${d}`).join(" or ")}.`;
}
