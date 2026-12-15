"""List possible issue closures for manual inspection. Only --ensure-closed can change state."""

import json
import subprocess
import sys
import time
from datetime import datetime, timedelta
from urllib.parse import urlencode


def api(path, *options):
    return json.loads(subprocess.check_output(["gh", "api", path, *options]))


def ensure_closed(repo, number, merged_at=None):
    """Only for the verified linked issue after a confirmed merge."""
    path = f"repos/{repo}/issues/{int(number)}"
    issue = api(path)
    if "pull_request" in issue:
        raise ValueError("Expected an issue, got a pull request")
    if issue["state"] == "open":
        if merged_at and any(e["event"] == "reopened" and e["created_at"] >= merged_at
                             for e in pages(f"{path}/events?per_page=100")):
            raise RuntimeError("Issue reopened after merge. Leave it open for review.")
        api(path, "-X", "PATCH", "-f", "state=closed", "-f", "state_reason=completed")
        issue = api(path)
        if merged_at and any(e["event"] == "reopened" and e["created_at"] >= merged_at
                             for e in pages(f"{path}/events?per_page=100")):
            raise RuntimeError("Detected concurrent reopen during closure. Review the issue timeline manually.")
    if issue["state"] != "closed":
        raise RuntimeError(f"Could not confirm closure of {repo}#{number}")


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


def main(args):
    repo, number, *options = args
    pr = api(f"repos/{repo}/pulls/{int(number)}")
    merge = pr["merge_commit_sha"]
    if not pr["merged_at"] or not merge:
        raise SystemExit("Expected a merged pull request")
    if options:
        from linked_issue import recorded_message

        if len(options) != 2 or options[0] != "--ensure-closed":
            raise SystemExit("Expected --ensure-closed ISSUE")
        issue = int(options[1])
        commit = api(f"repos/{repo}/git/commits/{merge}")
        sha = pr["head"]["sha"]
        expected = f"Merge pull request #{int(number)}\n\n" + recorded_message(int(number), sha, issue)
        if (len(commit["parents"]) != 2 or commit["parents"][1]["sha"] != sha
                or commit["message"].strip() != expected):
            raise SystemExit("Merge record does not match the verified PR, head and issue")
        ensure_closed(repo, issue, pr["merged_at"])
        return
    # Compare against the first parent to include exactly the commits introduced at merge.
    parent = api(f"repos/{repo}/git/commits/{merge}")["parents"][0]["sha"]
    comparison = f"repos/{repo}/compare/{parent}...{merge}?per_page=100"
    results = json.loads(subprocess.check_output(["gh", "api", "--paginate", "--slurp", comparison]))
    commits = {commit["sha"] for page in results for commit in page["commits"]}
    if len(commits) != results[0]["total_commits"] or merge not in commits:
        raise SystemExit("Incomplete merge history. Inspect all commits before auditing.")
    print(sorted(poll(lambda: candidates(repo, pr, commits))))


if __name__ == "__main__":
    main(sys.argv[1:])
