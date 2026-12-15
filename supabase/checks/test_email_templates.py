"""Contract test for the auth emails configured in supabase/config.jsonc.

Sign-up is confirmed by typing a 6-digit code into the sign-up page, so the Confirm signup email
must carry the code ({{ .Token }}) and never a confirmation link. Run from the repo root:
python3 -m unittest discover -s supabase/checks -p 'test_*.py'
"""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load_jsonc(path: Path) -> dict:
    """JSON with // line comments and trailing commas, as the Supabase CLI accepts it."""
    text = path.read_text()
    # Drop // comments outside strings: a string token is kept, a comment token is removed.
    text = re.sub(r'("(?:\\.|[^"\\])*")|//[^\n]*', lambda m: m.group(1) or "", text)
    text = re.sub(r",(\s*[}\]])", r"\1", text)
    return json.loads(text)


class ConfirmSignupEmailTest(unittest.TestCase):
    def setUp(self):
        self.email = load_jsonc(ROOT / "supabase" / "config.jsonc")["auth"]["email"]
        self.confirmation = self.email["template"]["confirmation"]

    def test_uses_the_confirmation_template_file(self):
        self.assertEqual(self.confirmation["content_path"], "./supabase/templates/confirmation.html")
        self.assertTrue((ROOT / "supabase" / "templates" / "confirmation.html").is_file())

    def test_template_carries_the_code_and_no_link(self):
        body = (ROOT / "supabase" / "templates" / "confirmation.html").read_text()
        self.assertIn("{{ .Token }}", body)
        self.assertNotIn("ConfirmationURL", body)
        self.assertNotIn("TokenHash", body)

    def test_subject_says_it_is_a_code(self):
        self.assertIn("code", self.confirmation["subject"].lower())

    def test_code_is_six_digits_and_confirmation_is_on(self):
        self.assertEqual(self.email["otp_length"], 6)
        self.assertTrue(self.email["enable_confirmations"])

    def test_template_promises_no_fixed_expiry(self):
        # Hosted projects set their own expiry, so the email mustn't name a duration.
        body = (ROOT / "supabase" / "templates" / "confirmation.html").read_text()
        self.assertNotRegex(body, r"\d+\s*(minute|hour|second)")


if __name__ == "__main__":
    unittest.main()
