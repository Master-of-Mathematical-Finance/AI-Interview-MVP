"""End-to-end check of the Confirm signup email against a running local Supabase.

Signs up a fresh address through the Auth API, waits for the email in the local mail catcher
(Mailpit), and checks it has the configured subject and a 6-digit code, and no confirmation link.
Needs `supabase start` first. Environment: API_URL and ANON_KEY (from `supabase status -o env`),
MAILPIT_URL (default http://127.0.0.1:54324). Exits 1 with the reason on failure.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.request
import uuid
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


def problems(message: dict, subject: str) -> list[str]:
    found = []
    text = f"{message.get('Text', '')}\n{message.get('HTML', '')}"
    if message.get("Subject") != subject:
        found.append(f"subject is {message.get('Subject')!r}, expected {subject!r}")
    if not re.search(r"(?<!\d)\d{6}(?!\d)", text):
        found.append("no 6-digit code in the email")
    if re.search(r"/auth/v1/verify|token_hash|https?://\S+/auth/callback", text):
        found.append("the email contains a confirmation link")
    return found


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
    found = problems(wait_for_email(mailpit, address), subject)
    if found:
        print("Confirm signup email is wrong: " + "; ".join(found))
        return 1
    print(f"Confirm signup email to {address}: subject and 6-digit code OK, no link.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
