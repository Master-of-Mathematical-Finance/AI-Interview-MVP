"""Checks that a pull request will close exactly one open issue of this repository when merged.

Rather than parse the description, it asks GitHub which issues the PR closes
(`closingIssuesReferences`): exactly the issues GitHub closes on merge, so a keyword inside a
comment or code block, or a reference to a pull request, never counts. GitHub only closes issues
for PRs into the default branch, so the PR must target it.

The result is posted as the `linked-issue` commit status on the PR's head commit, which the
merge procedure requires (see the superday-workflow skill).

Environment: REPO (owner/name), PR_NUMBER, HEAD_SHA, BASE_REF, DEFAULT_BRANCH, GITHUB_TOKEN.
Exits 1 with an explanation when the rule fails.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request
from collections.abc import Callable

HOW_TO = "Add a line like `Closes #123` to the description, naming the one open issue this PR completes."
STATUS_CONTEXT = "linked-issue"

QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: 10) {
        nodes { number state repository { nameWithOwner } }
      }
    }
  }
}
"""

# An issue GitHub will close on merge: {"number": 1, "state": "OPEN", "repository": {...}}.
Reference = dict
Lookup = Callable[[str, int], "list[Reference]"]


def problems(references: list[Reference], repo: str, base_ref: str, default_branch: str) -> list[str]:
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


def closing_references(token: str, repo: str, number: int) -> list[Reference]:
    owner, name = repo.split("/", 1)
    answer = _api(
        token,
        "POST",
        "https://api.github.com/graphql",
        {"query": QUERY, "variables": {"owner": owner, "name": name, "number": number}},
    )
    if answer.get("errors"):
        raise RuntimeError(f"GitHub GraphQL error: {answer['errors']}")
    return answer["data"]["repository"]["pullRequest"]["closingIssuesReferences"]["nodes"]


def post_status(token: str, repo: str, sha: str, ok: bool, description: str) -> None:
    _api(
        token,
        "POST",
        f"https://api.github.com/repos/{repo}/statuses/{sha}",
        {"state": "success" if ok else "failure", "context": STATUS_CONTEXT, "description": description[:140]},
    )


def main() -> int:
    env = os.environ
    repo, token, number = env["REPO"], env["GITHUB_TOKEN"], int(env["PR_NUMBER"])
    references = closing_references(token, repo, number)
    found = problems(references, repo, env["BASE_REF"], env["DEFAULT_BRANCH"])
    if found:
        for problem in found:
            print(problem)
        post_status(token, repo, env["HEAD_SHA"], False, found[0])
        return 1
    message = f"Closes #{references[0]['number']} · PR #{number}"
    print(message)
    post_status(token, repo, env["HEAD_SHA"], True, message)
    return 0


if __name__ == "__main__":
    sys.exit(main())
