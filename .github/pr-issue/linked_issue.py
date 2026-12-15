"""Checks that a pull request will close exactly one open issue of this repository when merged.

Two things must agree. GitHub's own answer to which issues merging closes
(`closingIssuesReferences`) must be exactly one open issue of this repo, so a keyword inside a
comment or code block, or a reference to a pull request, never counts. And the live description
must name that same issue with a closing keyword (`Closes #N`), so an issue linked only through
the Development sidebar, with no keyword in the description, doesn't count either. GitHub only
closes issues for PRs into the default branch, so the PR must target it.

The result is posted as the `linked-issue` commit status on the PR's head commit, which the
merge procedure requires (see the superday-workflow skill). The status is set to pending before
GitHub is asked, so a failed lookup never leaves an earlier success standing.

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
from collections.abc import Callable

HOW_TO = "Add a line like `Closes #123` to the description (not in code or a comment), naming the one open issue this PR completes."
STATUS_CONTEXT = "linked-issue"

QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      body
      baseRefName
      headRefOid
      closingIssuesReferences(first: 10) {
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}
"""

KEYWORD = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b", re.IGNORECASE)


def prose_runs(body: str) -> list[str]:
    """The prose of the description, one string per paragraph or heading, without any code.

    Parsed with markdown-it-py (CommonMark plus GitHub's tables and strikethrough), so code
    blocks, fenced code (in quotes and lists too), indented code, inline code spans (also across
    lines), images, HTML blocks and comments, and inline HTML never count as prose.
    """
    from markdown_it import MarkdownIt  # pinned in .github/pr-issue/requirements.txt

    # Entities and backslash escapes stay as written (`&#35;42` and `\#42` aren't `#42`), so the
    # keyword and number must appear literally in the description's source.
    md = MarkdownIt("commonmark", {"html": True}).enable(["table", "strikethrough"]).disable(["entity", "escape"])
    tokens = md.parse(body or "")
    runs = []
    for token in tokens:
        if token.type != "inline":
            continue
        # Code, images and inline HTML end a run, so a keyword and a number can't be joined across them,
        # and text inside an inline HTML element (`<code>Closes #1</code>`) isn't plain prose.
        parts: list[str] = []
        depth = 0
        for child in token.children or []:
            if child.type == "html_inline":
                runs.append("".join(parts))
                parts = []
                depth = max(0, depth + _tag_depth_change(child.content))
            elif child.type in ("code_inline", "image"):
                runs.append("".join(parts))
                parts = []
            elif depth:
                continue
            elif child.type == "text":
                parts.append(child.content)
            elif child.type in ("softbreak", "hardbreak"):
                parts.append(" ")
        runs.append("".join(parts))
    return runs


VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}


def _tag_depth_change(html: str) -> int:
    """+1 for an opening tag, -1 for a closing one, 0 for comments, void and self-closing tags."""
    # Attribute values are skipped whole, so a quoted ">" or "/>" can't end the tag early.
    match = re.match(r"""<(/?)([A-Za-z][\w-]*)(?:[^>"'/]|"[^"]*"|'[^']*'|/(?!>))*(/?)>""", html)
    if not match:
        return 0
    closing, name, self_closing = match.groups()
    if closing:
        return -1
    return 0 if self_closing or name.lower() in VOID_TAGS else 1


def keyword_issues(body: str) -> set[int]:
    """Issue numbers named after a closing keyword (`Closes #12`, `this fixes #12.`) in prose.

    GitHub's own closing references stay the authority; this only checks the description states
    the link too, outside code and comments.
    """
    return {int(n) for run in prose_runs(body) for n in KEYWORD.findall(run)}


def fingerprint(base_ref: str, body: str) -> str:
    """Short hash of the inputs a result was judged on, so a stale success can be spotted."""
    text = f"{base_ref}\n{(body or '').replace(chr(13) + chr(10), chr(10))}"
    return hashlib.sha256(text.encode()).hexdigest()[:12]


# An issue GitHub will close on merge: {"number": 1, "state": "OPEN", "repository": {...}}.
Reference = dict
Lookup = Callable[[str, int], "list[Reference]"]


def problems(
    references: list[Reference], repo: str, base_ref: str, default_branch: str, body: str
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
    named = keyword_issues(body)
    if not named:
        return [f"#{ref['number']} is linked, but the description has no closing keyword for it. {HOW_TO}"]
    if named != {ref["number"]}:
        listed = ", ".join(f"#{n}" for n in sorted(named))
        return [f"The description names {listed}, but GitHub links #{ref['number']}. Name only #{ref['number']}."]
    return []


def _api(token: str, method: str, url: str, payload: dict) -> dict:
    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode(),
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
    answer = _api(
        token,
        "POST",
        "https://api.github.com/graphql",
        {"query": QUERY, "variables": {"owner": owner, "name": name, "number": number}},
    )
    if answer.get("errors"):
        raise RuntimeError(f"GitHub GraphQL error: {answer['errors']}")
    return answer["data"]["repository"]["pullRequest"]


def post_status(token: str, repo: str, sha: str, state: str, description: str) -> None:
    _api(
        token,
        "POST",
        f"https://api.github.com/repos/{repo}/statuses/{sha}",
        {"state": state, "context": STATUS_CONTEXT, "description": description[:140]},
    )


def main() -> int:
    env = os.environ
    repo, token, number, sha = env["REPO"], env["GITHUB_TOKEN"], int(env["PR_NUMBER"]), env["HEAD_SHA"]
    post_status(token, repo, sha, "pending", f"Checking the linked issue · PR #{number}")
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
    body, base = pr["body"] or "", pr["baseRefName"]
    found = problems(references, repo, base, default_branch, body)
    if found:
        for problem in found[1:]:
            print(problem)
        return "failure", found[0]
    # The fingerprint binds the success to the description and base it was judged on; the merge
    # checklist recomputes it from the live PR (`fingerprint` mode) and must get the same value.
    return "success", f"Closes #{references[0]['number']} · PR #{number} · inputs {fingerprint(base, body)}"


def mark_posted() -> None:
    """Tells the workflow a terminal status is up, so its fallback step stays out of the way."""
    path = os.environ.get("GITHUB_ENV")
    if path:
        with open(path, "a", encoding="utf-8") as env_file:
            env_file.write("LINKED_ISSUE_POSTED=1\n")


def print_fingerprint() -> int:
    """`gh api repos/{repo}/pulls/{n} | python3 linked_issue.py fingerprint`: the live inputs' hash.

    Reads the PR's JSON from stdin, so the description reaches the hash byte for byte (a shell
    variable would drop its trailing newlines).
    """
    pr = json.load(sys.stdin)
    print(fingerprint(pr["base"]["ref"], pr.get("body") or ""))
    return 0


if __name__ == "__main__":
    sys.exit(print_fingerprint() if sys.argv[1:] == ["fingerprint"] else main())
