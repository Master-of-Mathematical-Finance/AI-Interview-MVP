"""List possible issue closures for manual inspection. Never change issue state."""

import json
import subprocess
import sys
import time
from datetime import datetime, timedelta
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


def candidates(repo, pr, commits=()):
    merged = datetime.fromisoformat(pr["merged_at"].replace("Z", "+00:00"))
    since = (merged - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    query = urlencode({"since": since, "state": "all", "per_page": 100})
    for issue in pages(f"repos/{repo}/issues?{query}"):
        if "pull_request" in issue:
            continue
        for event in pages(f"repos/{repo}/issues/{issue['number']}/events?per_page=100"):
            if event["event"] != "closed":
                continue
            if event.get("commit_id") in commits:
                yield issue["number"]
                break
            if (event.get("actor") or {}).get("login") != pr["merged_by"]["login"]:
                continue
            closed = datetime.fromisoformat(event["created_at"].replace("Z", "+00:00"))
            if 0 <= (closed - merged).total_seconds() < 120:
                yield issue["number"]


if __name__ == "__main__":
    _, repo, number = sys.argv
    pr = api(f"repos/{repo}/pulls/{int(number)}")
    merge = pr["merge_commit_sha"]
    if not pr["merged_at"] or not merge:
        raise SystemExit("Expected a merged pull request")
    # Compare against the first parent to include exactly the commits introduced at merge.
    parent = api(f"repos/{repo}/git/commits/{merge}")["parents"][0]["sha"]
    comparison = f"repos/{repo}/compare/{parent}...{merge}?per_page=100"
    results = json.loads(subprocess.check_output(["gh", "api", "--paginate", "--slurp", comparison]))
    commits = {commit["sha"] for page in results for commit in page["commits"]}
    if len(commits) != results[0]["total_commits"] or merge not in commits:
        raise SystemExit("Incomplete merge history. Inspect all commits before auditing.")
    print(sorted(poll(lambda: candidates(repo, pr, commits))))
