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

        self.module = smoke_signup_email
        self.template = (ROOT / "supabase" / "templates" / "confirmation.html").read_text()

    def check(self, html=None, text=None, subject="S", template=None):
        message = {"Subject": subject, "HTML": html, "Text": text}
        return self.module.problems(message, "S", template or self.template)

    def test_accepts_the_template_with_a_code_in_place(self):
        html = self.template.replace("{{ .Token }}", "246810")
        self.assertEqual(self.check(html), ([], "246810"))
        self.assertEqual(self.check(html, text="Your code\n\n246810\n"), ([], "246810"))
        # Line breaks and indentation may differ from the file.
        self.assertEqual(self.check("\n  " + html.replace("\n\n", "\n")), ([], "246810"))

    def test_rejects_controls_before_html_whitespace_normalization(self):
        html = self.template.replace("{{ .Token }}", "246810")
        for control in ("\x1c", "\x0b", "\u00a0"):
            self.assertTrue(self.check(html.replace(" ", " " + control, 1))[0])

    def test_rejects_invisible_characters_in_either_body(self):
        html = self.template.replace("{{ .Token }}", "246810")
        for invisible in ("\u200b", "\u200d", "\ufeff", "\u00ad", "\ufe0f", "\x00"):
            with self.subTest(invisible=invisible):
                template = self.template.replace("{{ .Token }}", "1" + invisible + "{{ .Token }}")
                self.assertTrue(self.module.template_problems(template))
                self.assertTrue(self.check(html, text="1" + invisible + "246810")[0])

    def test_rejects_bare_domains_in_either_body(self):
        html = self.template.replace("{{ .Token }}", "246810")
        for url in ("example.org/confirm", "auth.example.co.uk", "127.0.0.1:3000/verify"):
            with self.subTest(url=url):
                self.assertTrue(self.module.template_problems(self.template + f"<p>{url}</p>"))
                self.assertTrue(self.check(html, text=f"246810 {url}")[0])

    def test_rejects_unreadable_code_even_if_email_matches_template(self):
        for template in (
            self.template.replace("28px", "1px"),
            self.template.replace("6px", "500px"),
            self.template.replace("{{ .Token }}", "\u202e{{ .Token }}\u202c"),
        ):
            with self.subTest(template=template):
                self.assertTrue(self.module.template_problems(template))
        html = self.template.replace("{{ .Token }}", "246810")
        self.assertTrue(self.check(html, text="\u202e246810\u202c")[0])

    def test_rejects_any_html_body_that_isnt_the_template(self):
        code = self.template.replace("{{ .Token }}", "246810")
        for html in (
            None,
            "<p>246810</p>",
            code.replace("font-size: 28px", "font-size: 0.0px"),
            code.replace("246810", "<details><summary>Show code</summary>246810</details>"),
            code + '<form><button formaction="https://example.org/c">Confirm</button></form>',
            code.replace("<p>Enter", '<p hidden>123456</p><p>Enter'),
            code.replace("246810", "2468101"),
        ):
            with self.subTest(html=html):
                found, got = self.check(html)
                self.assertIsNone(got)
                self.assertTrue(any("isn't the confirmation template" in f for f in found), found)

    def test_rejects_digits_run_into_the_code(self):
        template = "<p>Code: 1{{ .Token }}</p>"
        found, code = self.check("<p>Code: 1246810</p>", template=template)
        self.assertIsNone(code)
        self.assertTrue(any("isn't the confirmation template" in f for f in found), found)
        self.assertTrue(any("digit stands next to" in f for f in found), found)

    def test_checks_the_plain_text_body(self):
        html = self.template.replace("{{ .Token }}", "246810")
        for text, expected in (
            ("Your code is in the HTML version.", "must show the code once"),
            ("Code 246810, again 246810", "must show the code once"),
            ("Code 135790", "shows 135790, the HTML body 246810"),
            ("246810 or HTTPS://example.org/confirm", "contains a link"),
            ("246810 or www.example.org", "contains a link"),
        ):
            with self.subTest(text=text):
                found, _ = self.check(html, text=text)
                self.assertTrue(any(expected in f for f in found), found)

    def test_rejects_a_wrong_subject(self):
        found, _ = self.check(self.template.replace("{{ .Token }}", "246810"), subject="Confirm Your Signup")
        self.assertEqual(found, ["subject is 'Confirm Your Signup', expected 'S'"])

    def test_the_real_template_meets_the_allowlist(self):
        self.assertEqual(self.module.template_problems(self.template), [])

    def test_the_allowlist_refuses_what_could_hide_the_code_or_link_out(self):
        token = "{{ .Token }}"
        for template in (
            f'<p style="font-size: 0.0px">{token}</p>',
            f'<p style="font-size: 0">{token}</p>',
            f"<p style=color:transparent>{token}</p>",
            f'<p style="font-size: 28px" style="opacity: 0">{token}</p>',
            f"<details><summary>Show</summary><p>{token}</p></details>",
            f"<p hidden>{token}</p>",
            f'<p class="otp">{token}</p>',
            f"<style>p {{ display: none }}</style><p>{token}</p>",
            f'<p>{token}</p><a href="https://example.org">x</a>',
            f'<p>{token}</p><button formaction="/c">x</button>',
            f"<p>{token}</p><p>www.example.org</p>",
            f"<p>{token}</p><!-- 123456 -->",
            f"<p>{token}</p><p>&#104;ttps&#58;</p>",
            f"<p>{token} {{{{ .ConfirmationURL }}}}</p>",
            "<p>No code</p>",
            f"<p>{token}</p><p>{token}</p>",
            f"<p>{token}</p><p>Reference 987654</p>",
            f"<p>1{token}</p>",
            f"<p>{token}9</p>",
            f"<p>1 {token}</p>",
            f"<p>1</span>{token}</p>",
            f"<p>1</p></p>{token}",
            f"<p>{token}",
            f"<h2><p>{token}</h2></p>",
        ):
            with self.subTest(template=template):
                self.assertNotEqual(self.module.template_problems(template), [])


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
