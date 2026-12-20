"""Fail a PR that touches both frontend/ and backend/, or changes a migration already on main.

Usage: python3 check_pr_scope.py <base sha> <head sha>
"""

import subprocess
import sys

MIGRATIONS = "supabase/migrations/"


def parse_name_status(text):
    """Turn `git diff --name-status -M` output into (status, old path, new path) tuples."""
    changes = []
    for line in text.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t")
        status = parts[0][0]
        old, new = (parts[1], parts[2]) if status in "RC" else (parts[1], parts[1])
        changes.append((status, old, new))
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
        if status in "MDR" and old.startswith(MIGRATIONS):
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
        ["git", "diff", "--name-status", "-M", f"{base}...{head}"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    found = problems(parse_name_status(diff))
    for problem in found:
        print(f"::error::{problem}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
