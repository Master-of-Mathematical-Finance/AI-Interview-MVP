"""End-to-end check of the Confirm signup email against a running local Supabase.

Signs up a fresh address through the Auth API, waits for the email in the local mail catcher
(Mailpit), and checks it has the configured subject and that its HTML body is exactly the
confirmation template with a 6-digit code in place of {{ .Token }} (the template itself held to a
strict allowlist: plain headings and paragraphs, a few font styles, no link), and that any
plain-text body shows the same code once and no link. Then it submits that code to Auth (`/auth/v1/verify`, type signup) and
checks Auth returns a session for the new address, so the code in the email is the real one.
Needs `supabase start` first. Environment: API_URL and ANON_KEY (from `supabase status -o env`),
MAILPIT_URL (default http://127.0.0.1:54324). Exits 1 with the reason on failure.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import uuid
from html.parser import HTMLParser
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_email_templates import ROOT, load_jsonc  # noqa: E402


def request(url: str, data: dict | None = None, headers: dict | None = None) -> dict:
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


def wait_for_email(mailpit: str, address: str, timeout: float = 30) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for message in request(f"{mailpit}/api/v1/messages").get("messages") or []:
            if any(to.get("Address", "").lower() == address for to in message.get("To") or []):
                return request(f"{mailpit}/api/v1/message/{message['ID']}")
        time.sleep(1)
    raise SystemExit(f"No email reached {address} in Mailpit within {timeout:.0f}s.")


TEMPLATE = ROOT / "supabase" / "templates" / "confirmation.html"
TOKEN = "{{ .Token }}"

# What the template may use. The checker can't render CSS, so rather than guess what hides text,
# the template is held to a small allowlist and the email must be exactly the template.
TEMPLATE_TAGS = {"h2", "p"}
TEMPLATE_STYLES = {
    "font-size": re.compile(r"28px"),
    "font-weight": re.compile(r"[4-9]00"),
    "letter-spacing": re.compile(r"6px"),
}
# The English confirmation email only needs printable ASCII and line whitespace.
UNEXPECTED_CHAR = re.compile(r"[^\x20-\x7e\r\n\t]")
LINK = re.compile(
    r"https?:|www\.|mailto:|//|\b(?:[\w-]+\.)+(?:[a-z]{2,}|xn--[\w-]+)\b|\b(?:\d{1,3}\.){3}\d{1,3}\b",
    re.IGNORECASE,
)


class _TemplateReader(HTMLParser):
    """Lists what the template uses that the allowlist doesn't allow."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.found: list[str] = []
        self.open: list[str] = []

    def handle_endtag(self, tag):
        # Every closing tag must close the element open at that point: a stray or crossed one
        # (`1</span>{{ .Token }}`) is ignored by mail clients and would join text the check splits.
        if not self.open or self.open[-1] != tag:
            self.found.append(f"the template closes <{tag}> where it isn't the open element")
        else:
            self.open.pop()

    def close(self):
        super().close()
        if self.open:
            self.found.append(f"the template leaves <{self.open[-1]}> unclosed")

    def handle_starttag(self, tag, attrs):
        self.open.append(tag)
        if tag not in TEMPLATE_TAGS:
            self.found.append(f"the template uses <{tag}>; only {', '.join(sorted(TEMPLATE_TAGS))} are allowed")
        for name, value in attrs:
            if name != "style":
                self.found.append(f"the template sets the {name!r} attribute; only style is allowed")
                continue
            for declaration in filter(str.strip, (value or "").split(";")):
                prop, _, setting = (part.strip().lower() for part in declaration.partition(":"))
                allowed = TEMPLATE_STYLES.get(prop)
                if not allowed or not allowed.fullmatch(setting):
                    self.found.append(f"the template styles {declaration.strip()!r}, which isn't allowed")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.open.pop()

    def handle_comment(self, data):
        self.found.append("the template has an HTML comment")

    def handle_decl(self, decl):
        self.found.append("the template has a declaration")

    def handle_pi(self, data):
        self.found.append("the template has a processing instruction")

    def handle_entityref(self, name):
        self.found.append(f"the template uses the entity &{name};")

    def handle_charref(self, name):
        self.found.append(f"the template uses the character reference &#{name};")


def template_problems(template: str) -> list[str]:
    """Why the template could hide its code or carry a link, by a strict allowlist."""
    found = []
    if UNEXPECTED_CHAR.search(template):
        found.append("the template contains unexpected or invisible characters")
    if template.count(TOKEN) != 1:
        found.append(f"the template must contain {TOKEN} exactly once")
    if template.count("{{") != 1:
        found.append(f"the template may use no template field but {TOKEN}")
    if re.search(r"\d\s*" + re.escape(TOKEN) + r"|" + re.escape(TOKEN) + r"\s*\d", template):
        found.append(f"a digit stands next to {TOKEN}, so the reader would see a longer number")
    if LINK.search(template):
        found.append("the template contains a link")
    if re.search(r"(?<!\d)\d{6}(?!\d)", template):
        found.append("the template contains another 6-digit number")
    reader = _TemplateReader()
    reader.feed(template)
    reader.close()
    return found + reader.found


def _squash(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def html_code(html: str, template: str) -> str | None:
    """The code, if the HTML body is exactly the template with a 6-digit code for {{ .Token }}."""
    before, _, after = _squash(template).partition(TOKEN)
    match = re.fullmatch(re.escape(before) + r"(\d{6})" + re.escape(after), _squash(html))
    return match.group(1) if match else None


def _six_digits(text: str) -> list[str]:
    return re.findall(r"(?<!\d)\d{6}(?!\d)", text)


def problems(message: dict, subject: str, template: str) -> tuple[list[str], str | None]:
    """What's wrong with the email, and its code when the HTML body is the template."""
    found = template_problems(template)
    if message.get("Subject") != subject:
        found.append(f"subject is {message.get('Subject')!r}, expected {subject!r}")
    html = message.get("HTML") or ""
    if UNEXPECTED_CHAR.search(html):
        found.append("the delivered HTML contains unexpected or invisible characters")
    code = html_code(html, template)
    if code and len(_six_digits(_squash(re.sub(r"<[^>]*>", " ", message["HTML"])))) != 1:
        code = None  # the code must stand alone: no other 6-digit number, no digits run into it
    if code is None:
        found.append("the HTML body isn't the confirmation template with a 6-digit code in place of the token")
    text = message.get("Text")
    if text:
        if UNEXPECTED_CHAR.search(text):
            found.append("the plain-text body contains unexpected or invisible characters")
        shown = _six_digits(text)
        if len(shown) != 1:
            found.append(f"the plain-text body must show the code once; it shows {shown}")
        elif code and shown[0] != code:
            found.append(f"the plain-text body shows {shown[0]}, the HTML body {code}")
        if LINK.search(text):
            found.append("the plain-text body contains a link")
    return found, code


def verify(api: str, key: str, address: str, code: str) -> str | None:
    """Submits the code to Auth; returns why it didn't confirm the account, or None."""
    try:
        answer = request(
            f"{api}/auth/v1/verify",
            {"type": "signup", "email": address, "token": code},
            {"apikey": key, "Authorization": f"Bearer {key}"},
        )
    except urllib.error.HTTPError as error:
        return f"Auth refused the code from the email ({error.code}: {error.read().decode()[:200]})"
    if not answer.get("access_token"):
        return "Auth accepted the code but returned no session"
    if (answer.get("user") or {}).get("email", "").lower() != address:
        return "Auth returned a session for a different address"
    return None


def main() -> int:
    api = os.environ["API_URL"].rstrip("/")
    key = os.environ["ANON_KEY"]
    mailpit = os.environ.get("MAILPIT_URL", "http://127.0.0.1:54324").rstrip("/")
    subject = load_jsonc(ROOT / "supabase" / "config.jsonc")["auth"]["email"]["template"]["confirmation"]["subject"]

    # Not example.com or a .test domain: Supabase Auth refuses those (email_address_invalid).
    # Local Supabase delivers everything to Mailpit, so nothing leaves the CI machine.
    address = f"smoke-{uuid.uuid4().hex[:12]}@superday-ci.dev"
    request(
        f"{api}/auth/v1/signup",
        {"email": address, "password": f"pw-{uuid.uuid4().hex}"},
        {"apikey": key, "Authorization": f"Bearer {key}"},
    )
    message = wait_for_email(mailpit, address)
    found, code = problems(message, subject, TEMPLATE.read_text())
    if found:
        print("Confirm signup email is wrong: " + "; ".join(found))
        return 1
    failure = verify(api, key, address, code)
    if failure:
        print(f"Confirm signup code doesn't work: {failure}")
        return 1
    print(f"Confirm signup email to {address}: subject OK, the template as written, and its code confirmed the account.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
