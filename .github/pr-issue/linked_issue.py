"""Checks that a pull request links exactly one issue with a GitHub closing keyword.

Every PR must say which issue it completes (`Closes #12`, `Fixes #12`, `Resolves owner/repo#12`)
so that merging it closes that issue. GitHub only acts on closing keywords in PRs that target
the default branch, so the PR must target it, and the reference must be an existing issue of
this repository (not a pull request).

Environment: PR_BODY (the description), REPO (owner/name), BASE_REF and DEFAULT_BRANCH, and
GITHUB_TOKEN for the read-only issue lookup. Exits 1 with an explanation when a rule fails.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections.abc import Callable

# GitHub's closing keywords, optionally followed by a colon, then #n or owner/repo#n.
KEYWORD = r"(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)"
CLOSING = re.compile(rf"\b{KEYWORD}:?\s+(?:([\w.-]+/[\w.-]+))?#(\d+)\b", re.IGNORECASE)
# Text where GitHub doesn't link closing keywords: HTML comments, fenced code blocks and inline
# code spans. Each becomes a space, so text on either side can't join into a keyword
# ("Clo<!-- x -->ses #1").
UNLINKED = re.compile(
    r"<!--.*?-->"  # HTML comment
    r"|^[ \t]*(`{3,}|~{3,})[^\n]*\n.*?(?:^[ \t]*\1[ \t]*$|\Z)"  # fenced block, to its fence or the end
    r"|(`+)(?:(?!\2).)+?\2",  # inline code span
    re.DOTALL | re.MULTILINE,
)

HOW_TO = "Add a line like `Closes #123` to the description, naming the one issue this PR completes."

# Fetches an issue as GitHub's REST API returns it, or None when it doesn't exist.
IssueLookup = Callable[[str, int], "dict | None"]


def linked_issues(body: str | None, repo: str) -> list[tuple[str, int]]:
    """The (repository, number) pairs the description closes, in order, without repeats."""
    seen: list[tuple[str, int]] = []
    for match in CLOSING.finditer(UNLINKED.sub(" ", body or "")):
        target = ((match.group(1) or repo).lower(), int(match.group(2)))
        if target[1] > 0 and target not in seen:
            seen.append(target)
    return seen


def problems(
    body: str | None, repo: str, base_ref: str, default_branch: str, lookup: IssueLookup
) -> list[str]:
    """Why this PR fails the rule; empty when it links exactly one open-able issue."""
    if base_ref != default_branch:
        return [
            f"This PR targets `{base_ref}`, but GitHub only closes linked issues for PRs into "
            f"`{default_branch}`. Retarget it to `{default_branch}`."
        ]
    issues = linked_issues(body, repo)
    if not issues:
        return [f"This PR doesn't link an issue. {HOW_TO}"]
    if len(issues) > 1:
        names = ", ".join(f"{r}#{n}" for r, n in issues)
        return [f"This PR links {len(issues)} issues ({names}); link exactly one. Split the work if it covers more."]
    (target_repo, number) = issues[0]
    if target_repo != repo.lower():
        return [f"{target_repo}#{number} is in another repository; link an issue of {repo}."]
    issue = lookup(repo, number)
    if issue is None:
        return [f"#{number} doesn't exist in {repo}. {HOW_TO}"]
    if "pull_request" in issue:
        return [f"#{number} is a pull request, not an issue. {HOW_TO}"]
    return []


def github_lookup(token: str) -> IssueLookup:
    def lookup(repo: str, number: int) -> dict | None:
        request = urllib.request.Request(
            f"https://api.github.com/repos/{repo}/issues/{number}",
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {token}",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code in (404, 410):
                return None
            raise

    return lookup


def main() -> int:
    env = os.environ
    repo = env["REPO"]
    found = problems(
        env.get("PR_BODY"),
        repo,
        env["BASE_REF"],
        env["DEFAULT_BRANCH"],
        github_lookup(env["GITHUB_TOKEN"]),
    )
    if found:
        for problem in found:
            print(problem)
        return 1
    (_, number) = linked_issues(env.get("PR_BODY"), repo)[0]
    print(f"Linked issue: #{number}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
