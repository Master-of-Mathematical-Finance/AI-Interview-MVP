import { describe, expect, it } from "vitest";

import { allowedEmailDomains, emailRequirement, isAllowedEmail, normalizedEmail } from "./email";

describe("isAllowedEmail with no domains configured", () => {
  it.each([
    "alice@gmail.com",
    "bob@utoronto.ca",
    "  Carol@Example.ORG ",
    "d.e+tag@sub.example.co.uk",
    "user@example.xn--p1ai",
    "o'brien@example.com",
    "a!#$%&*+/=?^_`{|}~-z@example.com",
    '"a,b"@example.com',
    '"alice@desk"@example.com',
    "user@bücher.de",
  ])("accepts %s", (email) => {
    expect(isAllowedEmail(email, [])).toBe(true);
  });

  it.each([
    "alice@",
    "@example.com",
    "not-an-email",
    "a@b",
    "a b@example.com",
    "a@@example.com",
    "a@example..com",
    "a@.example.com",
    "a@example.com.",
    "a@-example.com",
    "a@example-.com",
    "a@exam_ple.com",
    "a@example.c0m",
    "a..b@example.com",
    ".a@example.com",
    "a.@example.com",
    "a,b@example.com",
    "a(b)@example.com",
    "a<b>@example.com",
    "a;b@example.com",
    "a:b@example.com",
    "a[b]@example.com",
    'a"b@example.com',
    "a\\b@example.com",
    '""@example.com',
    "",
  ])("rejects malformed %s", (email) => {
    expect(isAllowedEmail(email, [])).toBe(false);
  });
});

describe("isAllowedEmail with domains configured", () => {
  const domains = ["mail.utoronto.ca", "utoronto.ca"];

  it.each(["alice@mail.utoronto.ca", "bob@utoronto.ca", "  Carol@MAIL.UTORONTO.CA "])("accepts %s", (email) => {
    expect(isAllowedEmail(email, domains)).toBe(true);
  });

  it.each(["alice@gmail.com", "alice@evilutoronto.ca", "alice@utoronto.ca.evil.com"])("rejects %s", (email) => {
    expect(isAllowedEmail(email, domains)).toBe(false);
  });
});

describe("isAllowedEmail with Unicode domains", () => {
  it("checks a Unicode domain as its punycode against the allow-list", () => {
    expect(isAllowedEmail("anna@bücher.de", ["xn--bcher-kva.de"])).toBe(true);
    expect(isAllowedEmail("anna@BÜCHER.de", ["xn--bcher-kva.de"])).toBe(true);
    expect(isAllowedEmail("anna@bücher.de", ["bucher.de"])).toBe(false);
  });

  it("reads a Unicode allow-list entry as its punycode too", () => {
    expect(isAllowedEmail("anna@bücher.de", allowedEmailDomains("Bücher.de"))).toBe(true);
    expect(isAllowedEmail("anna@xn--bcher-kva.de", allowedEmailDomains("bücher.de"))).toBe(true);
  });

  it("converts the domain as typed: lower-casing it first would turn some capital sigmas into a final one", () => {
    // "ΟΣ-Α" lower-cases to "ος-α" in JavaScript, but the URL standard reads it as "οσ-α".
    expect(normalizedEmail("Anna@ΟΣ-Α.com", [])).toBe(normalizedEmail("anna@οσ-α.com", []));
    expect(isAllowedEmail("anna@ΟΣ-Α.com", allowedEmailDomains("οσ-α.com"))).toBe(true);
    expect(isAllowedEmail("anna@οσ-α.com", allowedEmailDomains("ΟΣ-Α.com"))).toBe(true);
  });

  it("rejects characters the conversion would silently drop", () => {
    expect(isAllowedEmail("a@utoronto\u00AD.ca", ["utoronto.ca"])).toBe(false);
    expect(isAllowedEmail("a@uto\u200Bronto.ca", [])).toBe(false);
  });

  it("rejects a domain that has no valid punycode form", () => {
    expect(isAllowedEmail("anna@bü cher.de", [])).toBe(false);
    expect(isAllowedEmail("anna@exa%41mple.com", [])).toBe(false);
  });
});

describe("allowedEmailDomains", () => {
  it("is empty by default and parses a comma list", () => {
    expect(allowedEmailDomains("")).toEqual([]);
    expect(allowedEmailDomains("example.edu, Utoronto.ca,")).toEqual(["example.edu", "utoronto.ca"]);
  });
});

describe("emailRequirement", () => {
  it("names the configured domains, or asks for any valid address", () => {
    expect(emailRequirement([])).toBe("Enter a valid email address.");
    expect(emailRequirement(["a.ca", "b.ca"])).toBe("Use an email address ending in @a.ca or @b.ca.");
  });
});

describe("normalizedEmail", () => {
  it("gives the address as it is sent and checked: trimmed, lower-case, punycode domain", () => {
    expect(normalizedEmail("  Anna@Bücher.DE ", [])).toBe("anna@xn--bcher-kva.de");
    expect(normalizedEmail("bob@utoronto.ca", ["utoronto.ca"])).toBe("bob@utoronto.ca");
  });

  it("is null for an address that isn't allowed", () => {
    expect(normalizedEmail("a,b@example.com", [])).toBeNull();
    expect(normalizedEmail("bob@gmail.com", ["utoronto.ca"])).toBeNull();
  });
});
