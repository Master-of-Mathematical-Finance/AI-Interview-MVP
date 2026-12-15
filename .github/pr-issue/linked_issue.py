"""Checks that a pull request description links an issue with a GitHub closing keyword.

Every PR must say which issue it closes (`Closes #12`, `Fixes #12`, `Resolves owner/repo#12`),
so that merging it into the default branch closes the issue. Reads the description from the
PR_BODY environment variable and exits 1, with an explanation, when no issue is linked.
"""

from __future__ import annotations

import os
import re
import sys

# GitHub's closing keywords, optionally followed by a colon, then #n or owner/repo#n.
KEYWORD = r"(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)"
REFERENCE = r"(?:[\w.-]+/[\w.-]+)?#(\d+)"
CLOSING = re.compile(rf"\b{KEYWORD}:?\s+{REFERENCE}\b", re.IGNORECASE)
# HTML comments are not rendered, and GitHub ignores keywords inside them.
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)


def linked_issues(body: str | None) -> list[int]:
    """The issue numbers the description closes, in order, without repeats."""
    seen: list[int] = []
    for match in CLOSING.finditer(COMMENT.sub("", body or "")):
        number = int(match.group(1))
        if number > 0 and number not in seen:
            seen.append(number)
    return seen


def main() -> int:
    issues = linked_issues(os.environ.get("PR_BODY"))
    if not issues:
        print(
            "This PR doesn't link an issue. Add a line like `Closes #123` to the description "
            "(Fixes and Resolves work too), naming the issue this PR completes, so merging it "
            "closes that issue."
        )
        return 1
    print("Linked issues: " + ", ".join(f"#{n}" for n in issues))
    return 0


if __name__ == "__main__":
    sys.exit(main())
