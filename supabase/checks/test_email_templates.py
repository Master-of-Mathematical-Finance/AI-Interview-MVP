"""Contract test for the auth emails configured in supabase/config.jsonc.

Sign-up is confirmed by typing a 6-digit code into the sign-up page, so the Confirm signup email
must carry the code ({{ .Token }}) and never a confirmation link. Run from the repo root:
python3 -m unittest discover -s supabase/checks -p 'test_*.py'
"""

import io
import json
import re
import unittest
import urllib.error
from unittest import mock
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


class SmokeCheckTest(unittest.TestCase):
    """The end-to-end check's verdict on an email, without a running Supabase."""

    def setUp(self):
        import smoke_signup_email

        self.problems = smoke_signup_email.problems

        self.codes = smoke_signup_email.codes

    def test_accepts_a_code_email(self):
        self.assertEqual(self.problems({"Subject": "S", "Text": "Your code: 123456"}, "S"), [])
        html = '<p style="font-size: 28px">654321</p>'
        self.assertEqual(self.problems({"Subject": "S", "HTML": html}, "S"), [])
        self.assertEqual(self.codes({"HTML": html}), ["654321"])

    def test_accepts_the_real_template_with_a_code_in_place(self):
        body = (ROOT / "supabase" / "templates" / "confirmation.html").read_text()
        message = {"Subject": "S", "HTML": body.replace("{{ .Token }}", "246810")}
        self.assertEqual(self.problems(message, "S"), [])

    def test_rejects_digits_that_appear_only_in_markup(self):
        html = '<p data-id="123456" style="width:123456px">Your code is below.</p>'
        self.assertIn("no 6-digit code in the HTML body", self.problems({"Subject": "S", "HTML": html}, "S"))

    def test_rejects_any_link(self):
        for html in (
            '<a href="http://127.0.0.1:54321/auth/v1/verify?token=abc">x</a> 123456',
            '<a href="https://example.org/confirm/abc">Confirm</a> 123456',
            "<p>123456</p><p>Or open https://example.org/c/abc</p>",
        ):
            with self.subTest(html=html):
                self.assertIn("the HTML body contains a link", self.problems({"Subject": "S", "HTML": html}, "S"))

    def test_checks_both_bodies_of_a_multipart_email(self):
        ok = {"Subject": "S", "HTML": "<p>123456</p>", "Text": "Your code: 123456"}
        self.assertEqual(self.problems(ok, "S"), [])
        missing = {"Subject": "S", "HTML": "<p>123456</p>", "Text": "Your code is in the HTML version."}
        self.assertIn("no 6-digit code in the plain-text body", self.problems(missing, "S"))
        different = {"Subject": "S", "HTML": "<p>123456</p>", "Text": "Your code: 654321"}
        self.assertTrue(any("different codes" in f for f in self.problems(different, "S")))
        linked = {"Subject": "S", "HTML": "<p>123456</p>", "Text": "123456 or https://example.org/c"}
        self.assertIn("the plain-text body contains a link", self.problems(linked, "S"))

    def test_rejects_a_code_the_reader_cannot_see(self):
        for html in (
            '<p hidden>123456</p><p>See below.</p>',
            '<div style="display:none"><span>123456</span></div><p>See below.</p>',
            '<p style="font-size: 0">123456</p>',
            "<head><title>123456</title></head><p>See below.</p>",
        ):
            with self.subTest(html=html):
                self.assertIn("no 6-digit code in the HTML body", self.problems({"Subject": "S", "HTML": html}, "S"))

    def test_reads_text_across_inline_elements_as_the_reader_does(self):
        # The reader sees seven digits here, so there is no 6-digit code.
        html = "<p><span>123456</span>7</p>"
        self.assertIn("no 6-digit code in the HTML body", self.problems({"Subject": "S", "HTML": html}, "S"))
        # Blocks and line breaks do separate text.
        self.assertEqual(self.codes({"HTML": "<p>Code</p><p>123456</p><div>7</div>"}), ["123456"])
        self.assertEqual(self.codes({"HTML": "Code<br>123456<br>7"}), ["123456"])

    def test_counts_text_after_a_hidden_element(self):
        html = '<p hidden>Preview text</p><br><p style="font-size:28px">123456</p>'
        self.assertEqual(self.problems({"Subject": "S", "HTML": html}, "S"), [])

    def test_rejects_stylesheets_and_classes(self):
        html = "<style>.otp { display: none }</style><p class=\"otp\">123456</p>"
        found = self.problems({"Subject": "S", "HTML": html}, "S")
        self.assertIn("the HTML body uses a stylesheet or classes; use inline styles only", found)

    def test_rejects_styles_that_could_hide_the_code(self):
        for style in ("color: transparent", "opacity: 0.01", "position: absolute; left: -9999px", "clip: rect(0 0 0 0)"):
            with self.subTest(style=style):
                html = f'<p style="{style}">123456</p>'
                found = self.problems({"Subject": "S", "HTML": html}, "S")
                self.assertTrue(any("only font-family" in f for f in found), found)

    def test_rejects_unsafe_styles_however_the_attribute_is_written(self):
        for html in (
            "<p style=color:transparent>123456</p>",
            "<p STYLE='opacity:0.01'>123456</p>",
            '<p style="font-size:28px" style="color:white">123456</p>',
        ):
            with self.subTest(html=html):
                found = self.problems({"Subject": "S", "HTML": html}, "S")
                self.assertTrue(any("only font-family" in f for f in found), found)

    def test_allows_the_templates_own_styles(self):
        html = '<p style="font-size: 28px; font-weight: 600; letter-spacing: 6px; margin-top: 8px">123456</p>'
        self.assertEqual(self.problems({"Subject": "S", "HTML": html}, "S"), [])

    def test_rejects_a_bare_link_in_any_letter_case(self):
        found = self.problems({"Subject": "S", "Text": "123456 or HTTPS://example.org/confirm"}, "S")
        self.assertIn("the plain-text body contains a link", found)

    def test_rejects_the_same_code_shown_twice(self):
        found = self.problems({"Subject": "S", "Text": "Code 123456. Again: 123456"}, "S")
        self.assertTrue(any("show the code once" in f for f in found))

    def test_rejects_two_different_codes(self):
        found = self.problems({"Subject": "S", "Text": "Code 123456, reference 987654"}, "S")
        self.assertTrue(any("show the code once" in f for f in found))

    def test_rejects_a_missing_code_and_wrong_subject(self):
        found = self.problems({"Subject": "Confirm Your Signup", "Text": "Hello"}, "S")
        self.assertEqual(len(found), 2)


class VerifyTest(unittest.TestCase):
    """The smoke check submits the emailed code to Auth and needs a session back."""

    def setUp(self):
        import smoke_signup_email

        self.module = smoke_signup_email

    def test_accepts_a_session_for_the_address(self):
        answer = {"access_token": "t", "user": {"email": "a@b.dev"}}
        with mock.patch.object(self.module, "request", return_value=answer) as request:
            self.assertIsNone(self.module.verify("http://api", "k", "a@b.dev", "123456"))
        url, payload, _ = request.call_args.args
        self.assertEqual(url, "http://api/auth/v1/verify")
        self.assertEqual(payload, {"type": "signup", "email": "a@b.dev", "token": "123456"})

    def test_rejects_no_session_or_another_address(self):
        with mock.patch.object(self.module, "request", return_value={"user": {"email": "a@b.dev"}}):
            self.assertIn("no session", self.module.verify("http://api", "k", "a@b.dev", "1"))
        with mock.patch.object(self.module, "request", return_value={"access_token": "t", "user": {"email": "x@y.dev"}}):
            self.assertIn("different address", self.module.verify("http://api", "k", "a@b.dev", "1"))

    def test_reports_a_refused_code(self):
        error = urllib.error.HTTPError("u", 403, "Forbidden", {}, io.BytesIO(b'{"error_code":"otp_expired"}'))
        with mock.patch.object(self.module, "request", side_effect=error):
            self.assertIn("otp_expired", self.module.verify("http://api", "k", "a@b.dev", "1"))


if __name__ == "__main__":
    unittest.main()
