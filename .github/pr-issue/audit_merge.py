"""List possible issue closures for manual inspection. Never change issue state."""

import json
import subprocess
import sys
import time
from datetime import datetime
from urllib.parse import urlencode


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path]))


def pages(path):
    data = subprocess.check_output(["gh", "api", "--paginate", "--slurp", path])
    for page in json.loads(data):
        yield from page


def poll(fetch, wait=time.sleep, intervals=8):
    found = set(fetch())
    for _ in range(intervals):
        wait(15)
        found.update(fetch())
    return found


def candidates(repo, pr):
    merged = datetime.fromisoformat(pr["merged_at"].replace("Z", "+00:00"))
    query = urlencode({"since": pr["merged_at"], "state": "all", "per_page": 100})
    for issue in pages(f"repos/{repo}/issues?{query}"):
        if "pull_request" in issue:
            continue
        for event in pages(f"repos/{repo}/issues/{issue['number']}/events?per_page=100"):
            if event["event"] != "closed" or (event.get("actor") or {}).get("login") != pr["merged_by"]["login"]:
                continue
            closed = datetime.fromisoformat(event["created_at"].replace("Z", "+00:00"))
            if 0 <= (closed - merged).total_seconds() < 120:
                yield issue["number"]


if __name__ == "__main__":
    _, repo, number = sys.argv
    pr = api(f"repos/{repo}/pulls/{int(number)}")
    print(sorted(poll(lambda: candidates(repo, pr))))
