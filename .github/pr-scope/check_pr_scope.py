"""Fail a PR that touches both frontend/ and backend/, or changes a migration already on main.

Usage: python3 check_pr_scope.py <base sha> <head sha>
"""

import subprocess
import sys

MIGRATIONS = "supabase/migrations/"


def parse_name_status(text):
    """Turn `git diff --name-status -z -M` output into (status, old path, new path) tuples.

    -z keeps paths raw: Git quotes names with special characters in its normal output.
    """
    fields = text.split("\0")
    changes, i = [], 0
    while i < len(fields) and fields[i]:
        status = fields[i][0]
        if status in "RC":
            changes.append((status, fields[i + 1], fields[i + 2]))
            i += 3
        else:
            changes.append((status, fields[i + 1], fields[i + 1]))
            i += 2
    return changes


def problems(changes):
    found = []
    paths = {p for _, old, new in changes for p in (old, new)}
    if any(p.startswith("frontend/") for p in paths) and any(
        p.startswith("backend/") for p in paths
    ):
        found.append(
            "This PR touches both frontend/ and backend/. Split it into two issues and two PRs."
        )
    for status, old, _ in changes:
        # The old side of the diff is the merge base, so it is already on main.
        if status in "MDRT" and old.startswith(MIGRATIONS):
            found.append(
                f"{old} is already on main and may be applied. Revert the change"
                " and add a new migration instead."
            )
    return found


def main(argv):
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    base, head = argv[1], argv[2]
    diff = subprocess.run(
        ["git", "diff", "--name-status", "-z", "-M", f"{base}...{head}"],
        check=True,
        capture_output=True,
    ).stdout
    # Paths are bytes and need not be UTF-8: keep any other byte as-is, and print it escaped.
    diff = diff.decode("utf-8", "surrogateescape")
    sys.stdout.reconfigure(errors="backslashreplace")
    found = problems(parse_name_status(diff))
    for problem in found:
        print(f"::error::{problem}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
