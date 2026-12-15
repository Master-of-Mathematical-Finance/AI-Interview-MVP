"""Checks that a pull request will close exactly one open issue of this repository when merged.

Two things must agree. GitHub's own answer to which issues merging closes
(`closingIssuesReferences`) must be exactly one open issue of this repo, so a keyword inside a
comment or code block, or a reference to a pull request, never counts. And the live description
must name that same issue with a closing keyword (`Closes #N`), so an issue linked only through
the Development sidebar, with no keyword in the description, doesn't count either. GitHub only
closes issues for PRs into the default branch, so the PR must target it.

The result is posted as the `linked-issue` commit status on the PR's head commit, which the
merge procedure requires (see the superday-workflow skill). The workflow sets the status to
pending before this script asks GitHub, so a failed lookup never leaves an earlier success
standing; this script posts only the verdict.

Environment: REPO (owner/name), PR_NUMBER, HEAD_SHA, DEFAULT_BRANCH, GITHUB_TOKEN.
Exits 1 with an explanation when the rule fails.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import urllib.request
import urllib.error
from collections.abc import Callable

HOW_TO = (
    "Add a line that says only `Closes #123` to the description, as its own paragraph (a blank line "
    "before and after; not in a list, quote, code or comment), naming the one open issue this PR completes."
)
STATUS_CONTEXT = "linked-issue"

QUERY = """
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequest(number: $number) {
      title
      body
      baseRefName
      headRefOid
      closingIssuesReferences(first: 10) {
        nodes { number state repository { nameWithOwner } }
      }
      commits(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        totalCount
        nodes { commit { message } }
      }
    }
  }
}
"""

CLOSING = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?[ \t]+#([0-9]+)\b(?!\.\d)", re.I)


def visible_text(body: str):
    """Read literal closing references in visible prose. GitHub must also link the issue."""
    from markdown_it import MarkdownIt

    md = MarkdownIt("commonmark", {"html": True}).enable(["table", "strikethrough"]).disable(["entity", "text_join"])
    tags = []
    for inline in md.parse(body or ""):
        if inline.type == "html_block":
            for tag in re.finditer(r"</?(?:code|pre|kbd|samp)\b[^>]*>", re.sub(r"<!--.*?-->", "", inline.content, flags=re.S), re.I):
                name = re.match(r"</?(\w+)", tag[0])[1].lower()
                if tag[0].startswith("</"):
                    if tags and tags[-1] == name:
                        tags.pop()
                else:
                    tags.append(name)
        children = inline.children or []
        if inline.type != "inline":
            continue
        excluded = 0
        for token in children:
            if token.type == "html_inline":
                # Comments are self-contained. Ignore wrapped text until the matching end tag.
                tag = re.match(r"<(/?)([a-zA-Z][\w:-]*)", token.content)
                if tag:
                    name = tag[2].lower()
                    if tag[1]:
                        if tags and tags[-1] == name:
                            tags.pop()
                    elif name not in {"area", "base", "br", "col", "embed", "hr", "img", "input",
                                     "link", "meta", "param", "source", "track", "wbr"}:
                        tags.append(name)
            elif token.type in {"link_open", "link_close", "s_open", "s_close"}:
                excluded += token.nesting
            elif token.type == "text" and not excluded and not tags:
                yield token.content


def keyword_issues(body: str) -> set[int]:
    return {int(n) for text in visible_text(body) for n in CLOSING.findall(text)}


def merge_payload(number: int, sha: str, message: str = "Reviewed and tested.") -> dict:
    """Generate the complete merge request. Only the verified PR supplies closing references."""
    if number <= 0 or not re.fullmatch("[0-9a-f]{40}", sha) or message != "Reviewed and tested.":
        raise ValueError("Expected a PR number, reviewed commit SHA and fixed merge message")
    return {"commit_title": f"Merge pull request #{number}", "commit_message": message,
            "merge_method": "merge", "sha": sha}


# The fixed merge payload excludes the PR title. Check every included commit message.
ANY_CLOSING = re.compile(
    r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+"
    r"(?:([\w.-]+/[\w.-]+)?#(\d+)|https?://github\.com/([\w.-]+/[\w.-]+)/issues/(\d+))\b(?!\.\d)",
    re.IGNORECASE,
)


def closing_mentions(text: str, repo: str) -> set[tuple[str, int]]:
    """(owner/name lowercased, number) for every closing reference in the text."""
    found = set()
    for short_repo, short_number, url_repo, url_number in ANY_CLOSING.findall(text or ""):
        target = (short_repo or url_repo or repo).lower()
        found.add((target, int(short_number or url_number)))
    return found


def fingerprint(base_ref: str, body: str, title: str = "") -> str:
    """Short hash of the inputs a result was judged on, so a stale success can be spotted."""
    text = f"{base_ref}\n{title}\n{(body or '').replace(chr(13) + chr(10), chr(10))}"
    return hashlib.sha256(text.encode()).hexdigest()[:12]


# An issue GitHub will close on merge: {"number": 1, "state": "OPEN", "repository": {...}}.
Reference = dict
Lookup = Callable[[str, int], "list[Reference]"]


def problems(
    references: list[Reference],
    repo: str,
    base_ref: str,
    default_branch: str,
    body: str,
    landing: list[str] | None = None,
    lookup=None,
) -> list[str]:
    """Why this PR fails the rule; empty when merging it closes exactly one open issue here."""
    if base_ref != default_branch:
        return [
            f"This PR targets `{base_ref}`, but GitHub only closes linked issues for PRs into "
            f"`{default_branch}`. Retarget it to `{default_branch}`."
        ]
    if not references:
        return [f"Merging this PR wouldn't close any issue. {HOW_TO}"]
    if len(references) > 1:
        names = ", ".join(f"{r['repository']['nameWithOwner']}#{r['number']}" for r in references)
        return [f"Merging this PR would close {len(references)} issues ({names}); link exactly one."]
    (ref,) = references
    if ref["repository"]["nameWithOwner"].lower() != repo.lower():
        return [f"{ref['repository']['nameWithOwner']}#{ref['number']} is in another repository; link an issue of {repo}."]
    if ref["state"] != "OPEN":
        return [f"#{ref['number']} is already closed. Link the open issue this PR completes."]
    # Explicit external targets can be hidden from this repository's workflow token.
    if any(target != repo.lower() for text in visible_text(body) for target, _ in closing_mentions(text, repo)):
        return ["Remove external closing references from the description. Use a plain mention instead."]
    named = {n for text in visible_text(body) for target, n in closing_mentions(text, repo) if target == repo.lower()}
    if not named:
        return [f"#{ref['number']} is linked, but the description has no closing keyword for it. {HOW_TO}"]
    if ref["number"] not in named:
        listed = ", ".join(f"#{n}" for n in sorted(named))
        return [f"The description names {listed}, but GitHub links #{ref['number']}. Name only #{ref['number']}."]
    # Commit messages land on the default branch too, and GitHub closes any issue
    # a closing keyword names there, whatever the description says.
    expected = (repo.lower(), ref["number"])
    others = sorted({m for text in landing or [] for m in closing_mentions(text, repo)} - {expected})
    if lookup:
        others = [(r, n) for r, n in others if lookup(r, n)]
    if others:
        listed = ", ".join(f"{r}#{n}" if r != repo.lower() else f"#{n}" for r, n in others)
        return [f"A commit message would also close {listed}. Reword it (e.g. `Part of #N`)."]
    return []


def is_issue(token, repo, number, current_repo):
    """GitHub's Issues endpoint also returns PRs. Ignore those and missing numbers."""
    try:
        issue = _api(token, "GET", f"https://api.github.com/repos/{repo}/issues/{number}", None)
    except urllib.error.HTTPError as error:
        if error.code == 404 and repo.lower() == current_repo.lower():
            return False
        raise
    return "pull_request" not in issue  # Closed issues can reopen before merge.


def _api(token: str, method: str, url: str, payload: dict | None) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode() if payload is not None else None,
        method=method,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)


def pull_request(token: str, repo: str, number: int) -> dict:
    """The live PR: its description, base branch, head commit and closing references."""
    owner, name = repo.split("/", 1)
    variables = {"owner": owner, "name": name, "number": number}
    nodes = []
    seen = set()
    snapshot = None
    while True:
        answer = _api(token, "POST", "https://api.github.com/graphql", {"query": QUERY, "variables": variables})
        if answer.get("errors"):
            raise RuntimeError(f"GitHub GraphQL error: {answer['errors']}")
        pr = answer["data"]["repository"]["pullRequest"]
        pr["liveDefault"] = answer["data"]["repository"]["defaultBranchRef"]["name"]
        current = {k: v for k, v in pr.items() if k != "commits"}
        if snapshot is not None and current != snapshot:
            raise RuntimeError("PR changed while reading commits")
        snapshot = current
        commits = pr["commits"]
        nodes.extend(commits["nodes"])
        page = commits["pageInfo"]
        if not page["hasNextPage"]:
            commits["nodes"] = nodes
            return pr
        cursor = page["endCursor"]
        if not cursor or cursor in seen:
            raise RuntimeError("GitHub returned a missing or repeated commit cursor")
        seen.add(cursor)
        variables = {**variables, "after": cursor}


def post_status(token: str, repo: str, sha: str, state: str, description: str) -> None:
    payload = {"state": state, "context": STATUS_CONTEXT, "description": description[:140]}
    if os.environ.get("GITHUB_RUN_ID"):
        payload["target_url"] = f"https://github.com/{repo}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    _api(token, "POST", f"https://api.github.com/repos/{repo}/statuses/{sha}", payload)


def verify_run(status, url, number, issue, fp):
    expected = f"Closes #{issue} · PR #{number} · inputs {fp}"
    if status["state"] != "success" or status["description"] != expected or status.get("target_url") != url:
        raise ValueError("The current status does not match the verified workflow run")


def main() -> int:
    env = os.environ
    repo, token, number, sha = env["REPO"], env["GITHUB_TOKEN"], int(env["PR_NUMBER"]), env["HEAD_SHA"]
    # The workflow posts pending before this runs (one write per run, so status writes per commit
    # stay well under GitHub's cap); this posts only the verdict.
    try:
        state, message = judge(token, repo, number, sha, env["DEFAULT_BRANCH"])
    except Exception as error:  # noqa: BLE001 - anything unexpected must fail the status
        state, message = "failure", "Couldn't check the linked issue; re-run this job"
        print(f"{message}: {error!r}")
    print(message)
    post_status(token, repo, sha, state, message)
    mark_posted()
    return 0 if state == "success" else 1


def judge(token: str, repo: str, number: int, sha: str, default_branch: str) -> tuple[str, str]:
    """The terminal status for this run: ("success" | "failure", description)."""
    pr = pull_request(token, repo, number)
    head = pr["headRefOid"]
    if head != sha:
        # Someone pushed meanwhile: this run's commit is no longer the PR's head, and the push
        # starts a run of its own for the new head.
        return "failure", f"Head moved to {head[:7]} during the check; that commit is checked separately"
    references = pr["closingIssuesReferences"]["nodes"]
    body, base, title = pr["body"] or "", pr["baseRefName"], pr["title"] or ""
    commits = pr["commits"]
    if commits["totalCount"] != len(commits["nodes"]):
        return "failure", f"This PR has {commits['totalCount']} commits; incomplete commit response. Retry the check."
    landing = [node["commit"]["message"] for node in commits["nodes"]]

    def lookup(target, issue):
        return is_issue(token, target, issue, repo)

    found = problems(references, repo, base, pr.get("liveDefault", default_branch), body, landing, lookup)
    if found:
        for problem in found[1:]:
            print(problem)
        return "failure", found[0]
    if pull_request(token, repo, number) != pr:
        return "failure", "PR or closing references changed during issue lookups. Retry the check."
    # The fingerprint binds the success to the description and base it was judged on; the merge
    # checklist recomputes it from the live PR (`fingerprint` mode) and must get the same value.
    return "success", f"Closes #{references[0]['number']} · PR #{number} · inputs {fingerprint(base, body, title)}"


def mark_posted() -> None:
    """Tells the workflow a terminal status is up, so its fallback step stays out of the way."""
    path = os.environ.get("GITHUB_ENV")
    if path:
        with open(path, "a", encoding="utf-8") as env_file:
            env_file.write("LINKED_ISSUE_POSTED=1\n")


def recorded_message(number, sha, issue):
    return f"Reviewed and tested. Verified PR {number} at {sha} for issue {issue}."


def checked_payload(pr, number, sha, expected, issue=None):
    actual = fingerprint(pr["base"]["ref"], pr.get("body") or "", pr.get("title") or "")
    if pr["head"]["sha"] != sha or actual != expected:
        raise ValueError("PR changed since the linked-issue check. Recheck before merging.")
    payload = merge_payload(number, sha)
    if issue is not None:
        targets = {pair for text in visible_text(pr["body"]) for pair in closing_mentions(text, pr["base"]["repo"]["full_name"])}
        if (pr["base"]["repo"]["full_name"].lower(), issue) not in targets:
            raise ValueError("Expected the verified closing reference")
        payload["commit_message"] = recorded_message(number, sha, issue)
    return payload


def dispatch_run(runs, number, nonce):
    title = f"Linked issue · PR #{number} · {nonce}"
    run = next((run for run in runs if run["display_title"] == title), None)
    if run and run.get("status") == "completed" and run.get("conclusion") != "success":
        raise RuntimeError("Dispatch did not succeed. Do not rely on an earlier commit status.")
    return run


def print_fingerprint() -> int:
    """`gh api repos/{repo}/pulls/{n} | python3 linked_issue.py fingerprint`: the live inputs' hash.

    Reads the PR's JSON from stdin, so the description reaches the hash byte for byte (a shell
    variable would drop its trailing newlines).
    """
    pr = json.load(sys.stdin)
    print(fingerprint(pr["base"]["ref"], pr.get("body") or "", pr.get("title") or ""))
    return 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["verify-run"]:
        _, _, url, number, issue, fp = sys.argv
        verify_run(json.load(sys.stdin), url, int(number), int(issue), fp)
        sys.exit(0)
    if sys.argv[1:2] == ["dispatch-run"]:
        _, _, number, nonce = sys.argv
        print(json.dumps(dispatch_run(json.load(sys.stdin)["workflow_runs"], int(number), nonce)))
        sys.exit(0)
    if sys.argv[1:2] == ["merge-payload"]:
        _, _, number, sha, expected, issue = sys.argv
        print(json.dumps(checked_payload(json.load(sys.stdin), int(number), sha, expected, int(issue))))
        sys.exit(0)
    sys.exit(print_fingerprint() if sys.argv[1:] == ["fingerprint"] else main())
