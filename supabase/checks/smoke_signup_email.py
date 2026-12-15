"""End-to-end check of the Confirm signup email against a running local Supabase.

Signs up a fresh address through the Auth API, waits for the email in the local mail catcher
(Mailpit), and checks it has the configured subject, exactly one 6-digit code in the text a reader
sees, and no link at all. Then it submits that code to Auth (`/auth/v1/verify`, type signup) and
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


VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
NEVER_SHOWN = {"style", "script", "head", "title", "template"}
INLINE = {"a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font", "i", "kbd", "label", "mark",
          "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"}
HIDING_STYLE = re.compile(r"display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])|opacity\s*:\s*0(?![.\d])", re.I)


# Inline style properties that can't make text invisible (a zero font size is caught separately).
SAFE_STYLES = {"font-family", "font-size", "font-weight", "letter-spacing", "line-height", "margin", "padding", "text-align"}


class _StyleCollector(HTMLParser):
    """Collects every style attribute value as an HTML parser reads it: quoted, unquoted or repeated."""

    def __init__(self) -> None:
        super().__init__()
        self.styles: list[str] = []

    def handle_starttag(self, tag, attrs):
        self.styles += [value or "" for name, value in attrs if name == "style"]


def unsafe_style_properties(html: str) -> set[str]:
    """Inline style properties in the email outside SAFE_STYLES (colour, opacity, position, …)."""
    collector = _StyleCollector()
    collector.feed(html)
    collector.close()
    props = set()
    for style in collector.styles:
        for declaration in style.split(";"):
            name = declaration.split(":", 1)[0].strip().lower()
            if name and not any(name == safe or name.startswith(f"{safe}-") for safe in SAFE_STYLES):
                props.add(name)
    return props


class _Reader(HTMLParser):
    """Collects the text a reader sees and every link target in an HTML email.

    Text inside non-rendered elements, or inside an element (and its descendants) marked `hidden`
    or styled out of sight, doesn't count as seen.
    """

    def __init__(self) -> None:
        super().__init__()
        self.text: list[str] = []
        self.links: list[str] = []
        self._open: list[tuple[str, bool]] = []  # (tag, hides its content)

    def handle_starttag(self, tag, attrs):
        self.links += [value for name, value in attrs if name in ("href", "src", "action") and value]
        if tag not in INLINE:
            self.text.append("\n")  # a block or a line break separates text; inline tags don't
        if tag in VOID:
            return
        values = dict(attrs)
        hides = tag in NEVER_SHOWN or "hidden" in values or bool(HIDING_STYLE.search(values.get("style") or ""))
        self._open.append((tag, hides))

    def handle_endtag(self, tag):
        if tag not in INLINE:
            self.text.append("\n")
        for index in range(len(self._open) - 1, -1, -1):
            if self._open[index][0] == tag:
                del self._open[index:]
                return

    def handle_data(self, data):
        if not any(hides for _, hides in self._open):
            self.text.append(data)


def bodies(message: dict) -> list[tuple[str, str, list[str]]]:
    """Each body the email has, as (name, visible text, links): the HTML part and the plain text."""
    found = []
    if message.get("HTML"):
        reader = _Reader()
        reader.feed(message["HTML"])
        found.append(("HTML", "".join(reader.text), reader.links))
    if message.get("Text"):
        found.append(("plain-text", message["Text"], []))
    return found


def _six_digits(text: str) -> list[str]:
    return re.findall(r"(?<!\d)\d{6}(?!\d)", text)


def codes(message: dict) -> list[str]:
    """The 6-digit numbers a reader sees, from the first body (HTML if there is one)."""
    found = bodies(message)
    return _six_digits(found[0][1]) if found else []


def problems(message: dict, subject: str) -> list[str]:
    found = []
    if message.get("Subject") != subject:
        found.append(f"subject is {message.get('Subject')!r}, expected {subject!r}")
    parts = bodies(message)
    if not parts:
        return found + ["the email has no body"]
    # The checker can't render CSS, so the template's styling is kept to what can't hide text:
    # no stylesheets or classes, and inline styles only from SAFE_STYLES.
    html = message.get("HTML") or ""
    if re.search(r"<style\b|<link\b[^>]*stylesheet|\sclass\s*=", html, re.IGNORECASE):
        found.append("the HTML body uses a stylesheet or classes; use inline styles only")
    for prop in sorted(unsafe_style_properties(html)):
        found.append(f"the HTML body styles {prop!r}; only {', '.join(sorted(SAFE_STYLES))} are allowed")
    per_body = {}
    for name, text, links in parts:
        shown = _six_digits(text)
        if not shown:
            found.append(f"no 6-digit code in the {name} body")
        elif len(shown) > 1:
            found.append(f"the {name} body shows {len(shown)} six-digit numbers ({shown}); it must show the code once")
        else:
            per_body[name] = shown[0]
        if links or re.search(r"https?://|www\.", text, re.IGNORECASE):
            found.append(f"the {name} body contains a link")
    if len(set(per_body.values())) > 1:
        found.append(f"the HTML and plain-text bodies show different codes: {per_body}")
    return found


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
    found = problems(message, subject)
    if found:
        print("Confirm signup email is wrong: " + "; ".join(found))
        return 1
    failure = verify(api, key, address, codes(message)[0])
    if failure:
        print(f"Confirm signup code doesn't work: {failure}")
        return 1
    print(f"Confirm signup email to {address}: subject OK, no link, and its code confirmed the account.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
