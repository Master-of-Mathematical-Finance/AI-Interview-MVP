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

import json
import os
import re
import sys
import urllib.request
from collections.abc import Callable

HOW_TO = "Add a line like `Closes #123` to the description, naming the one open issue this PR completes."
STATUS_CONTEXT = "linked-issue"

QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      body
      baseRefName
      closingIssuesReferences(first: 10) {
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}
"""

KEYWORD = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b", re.IGNORECASE)
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
QUOTE = re.compile(r"^(?: {0,3}> ?)+")


def keyword_issues(body: str) -> set[int]:
    """Issue numbers named after a closing keyword in the description's prose.

    Skips HTML comments, fenced and indented code blocks (also inside blockquotes), and inline
    code, roughly as GitHub renders them. GitHub's own closing references stay the authority; this only checks the
    description states the link too.
    """
    text = re.sub(r"<!--.*?-->", "", body or "", flags=re.DOTALL)
    prose, fence = [], None
    for line in text.splitlines():
        line = QUOTE.sub("", line)
        match = FENCE.match(line)
        if fence:
            if match and match.group(1)[0] == fence[0] and len(match.group(1)) >= len(fence):
                fence = None
            continue
        if match:
            fence = match.group(1)
            continue
        if line.startswith(("    ", "\t")):
            continue
        prose.append(re.sub(r"(`+).*?\1", "", line))
    return {int(n) for n in KEYWORD.findall("\n".join(prose))}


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
    """The live PR: its description, base branch and closing references."""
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
        pr = pull_request(token, repo, number)
    except Exception as error:  # noqa: BLE001 - any failed lookup must fail the status
        print(f"Couldn't ask GitHub about PR #{number}: {error}")
        post_status(token, repo, sha, "failure", "Couldn't check the linked issue; re-run this job")
        return 1
    references = pr["closingIssuesReferences"]["nodes"]
    found = problems(references, repo, pr["baseRefName"], env["DEFAULT_BRANCH"], pr["body"] or "")
    if found:
        for problem in found:
            print(problem)
        post_status(token, repo, sha, "failure", found[0])
        return 1
    message = f"Closes #{references[0]['number']} · PR #{number}"
    print(message)
    post_status(token, repo, sha, "success", message)
    return 0


if __name__ == "__main__":
    sys.exit(main())
