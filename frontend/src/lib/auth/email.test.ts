import { describe, expect, it } from "vitest";

import { allowedEmailDomains, emailRequirement, isAllowedEmail } from "./email";

describe("isAllowedEmail with no domains configured", () => {
  it.each([
    "alice@gmail.com",
    "bob@utoronto.ca",
    "  Carol@Example.ORG ",
    "d.e+tag@sub.example.co.uk",
    "user@example.xn--p1ai",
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
