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


class _Reader(HTMLParser):
    """Collects the text a reader sees and every link target in an HTML email."""

    def __init__(self) -> None:
        super().__init__()
        self.text: list[str] = []
        self.links: list[str] = []
        self._hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script", "head", "title"):
            self._hidden += 1
        self.links += [value for name, value in attrs if name in ("href", "src", "action") and value]

    def handle_endtag(self, tag):
        if tag in ("style", "script", "head", "title") and self._hidden:
            self._hidden -= 1

    def handle_data(self, data):
        if not self._hidden:
            self.text.append(data)


def bodies(message: dict) -> list[tuple[str, str, list[str]]]:
    """Each body the email has, as (name, visible text, links): the HTML part and the plain text."""
    found = []
    if message.get("HTML"):
        reader = _Reader()
        reader.feed(message["HTML"])
        found.append(("HTML", " ".join(reader.text), reader.links))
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
    per_body = {}
    for name, text, links in parts:
        shown = set(_six_digits(text))
        if not shown:
            found.append(f"no 6-digit code in the {name} body")
        elif len(shown) > 1:
            found.append(f"more than one 6-digit number in the {name} body: {sorted(shown)}")
        else:
            per_body[name] = shown.pop()
        if links or re.search(r"https?://|www\.", text):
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
