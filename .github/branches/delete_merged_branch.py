"""Delete a pull request's branch once it has merged.

Run by .github/workflows/delete-merged-branch.yml:
  event  the merged PR in $GITHUB_EVENT_PATH (pull_request_target, closed)
  sweep  every merged PR's branch that is still there (manual run)

A branch is deleted only if all of these hold:
- the PR merged, and its branch lives in this repository (not a fork);
- the branch is not the default branch, main or master;
- the branch still points at the PR's merged head (nobody pushed after);
- no open PR uses the branch as its head or its base (deleting a base
  would close the PRs stacked on it).

Uses only the standard library and the gh CLI (GH_TOKEN, REPO).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.parse

PROTECTED = {"main", "master"}


def decide(pr: dict, ref_sha: str | None, open_heads: set[str], open_bases: set[str],
           repo: str, default_branch: str) -> tuple[bool, str]:
    """Return (delete?, reason) for one merged PR's head branch."""
    head = pr.get("head") or {}
    branch = head.get("ref", "")
    if not pr.get("merged_at"):
        return False, "not merged"
    head_repo = (head.get("repo") or {}).get("full_name", "")
    if head_repo.lower() != repo.lower():
        return False, "branch is in another repository"
    if not branch or branch in PROTECTED or branch == default_branch:
        return False, "protected branch"
    if ref_sha is None:
        return False, "already deleted"
    if ref_sha != head.get("sha"):
        return False, "branch moved after the merge"
    if branch in open_heads:
        return False, "an open PR uses this branch"
    if branch in open_bases:
        return False, "an open PR is based on this branch"
    return True, "merged"


def gh(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run(["gh", "api", *args], capture_output=True, text=True, check=check)


def ref_path(repo: str, branch: str) -> str:
    return f"repos/{repo}/git/refs/heads/{urllib.parse.quote(branch, safe='/')}"


def branch_sha(repo: str, branch: str) -> str | None:
    # git/ref (singular) matches exactly; git/refs would also match prefixes.
    path = f"repos/{repo}/git/ref/heads/{urllib.parse.quote(branch, safe='/')}"
    res = gh(path, "--jq", ".object.sha", check=False)
    if res.returncode != 0:
        if "Not Found" in (res.stdout + res.stderr):
            return None
        raise RuntimeError(f"could not read {branch}: {res.stderr.strip()}")
    return res.stdout.strip() or None


def pulls(repo: str, state: str) -> list[dict]:
    out: list[dict] = []
    page = 1
    while True:
        res = gh(f"repos/{repo}/pulls?state={state}&per_page=100&page={page}")
        batch = json.loads(res.stdout or "[]")
        out.extend(batch)
        if len(batch) < 100:
            return out
        page += 1


def delete_branch(repo: str, branch: str) -> None:
    gh("-X", "DELETE", ref_path(repo, branch))


def handle(prs: list[dict], repo: str, default_branch: str, open_prs: list[dict],
           sha_of=None, delete=None) -> list[tuple[str, bool, str]]:
    """Decide and act on each merged PR's branch; return (branch, deleted, reason)."""
    sha_of = sha_of or branch_sha
    delete = delete or delete_branch
    open_heads = {p["head"]["ref"] for p in open_prs
                  if (p["head"].get("repo") or {}).get("full_name", "").lower() == repo.lower()}
    open_bases = {p["base"]["ref"] for p in open_prs}
    results = []
    seen: set[str] = set()
    # Newest first, so a reused branch name is judged by its latest merged PR.
    for pr in sorted(prs, key=lambda p: p.get("merged_at") or "", reverse=True):
        branch = (pr.get("head") or {}).get("ref", "")
        if branch in seen:
            continue
        seen.add(branch)
        if not pr.get("merged_at"):
            results.append((branch, False, "not merged"))
            continue
        same_repo = ((pr.get("head") or {}).get("repo") or {}).get("full_name", "").lower() == repo.lower()
        sha = sha_of(repo, branch) if same_repo and branch not in PROTECTED else None
        ok, reason = decide(pr, sha, open_heads, open_bases, repo, default_branch)
        if ok:
            delete(repo, branch)
        results.append((branch, ok, reason))
    return results


def main(argv: list[str]) -> int:
    mode = argv[0] if argv else "event"
    repo = os.environ.get("REPO", "")
    default_branch = os.environ.get("DEFAULT_BRANCH", "main")
    if mode == "event":
        with open(os.environ["GITHUB_EVENT_PATH"]) as fh:
            prs = [json.load(fh)["pull_request"]]
    elif mode == "sweep":
        prs = [p for p in pulls(repo, "closed") if p.get("merged_at")]
    else:
        print(f"::error::unknown mode {mode!r}; use event or sweep")
        return 2
    # DRY_RUN=1 reports what would be deleted and deletes nothing.
    dry = os.environ.get("DRY_RUN") == "1"
    delete = (lambda r, b: None) if dry else delete_branch
    results = handle(prs, repo, default_branch, pulls(repo, "open"), delete=delete)
    for branch, deleted, reason in results:
        verb = ("would delete" if dry else "deleted") if deleted else "kept"
        print(f"{verb} {branch}: {reason}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
