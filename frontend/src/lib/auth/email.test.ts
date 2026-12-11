import { describe, expect, it } from "vitest";

import { allowedEmailDomains, isAllowedEmail } from "./email";

describe("isAllowedEmail", () => {
  it.each(["alice@mail.utoronto.ca", "bob@utoronto.ca", "  Carol@MAIL.UTORONTO.CA "])(
    "accepts UofT address %s",
    (email) => {
      expect(isAllowedEmail(email)).toBe(true);
    },
  );

  it.each([
    "alice@gmail.com",
    "alice@evilutoronto.ca",
    "alice@utoronto.ca.evil.com",
    "alice@",
    "not-an-email",
    "",
  ])("rejects %s", (email) => {
    expect(isAllowedEmail(email)).toBe(false);
  });

  it("reads extra domains from configuration", () => {
    expect(allowedEmailDomains("example.edu, Utoronto.ca")).toEqual(["example.edu", "utoronto.ca"]);
    expect(isAllowedEmail("x@example.edu", ["example.edu"])).toBe(true);
  });
});
