"""Review a pull request with a GPT model and post the result as a PR comment.

Runs in .github/workflows/ai-review.yml. It talks to any OpenAI-compatible API
(`/chat/completions`) and uses only the standard library plus the `gh` CLI.

Settings come from the environment:
  AI_REVIEW_API_KEY   secret key for the API (a repository secret, never committed)
  AI_REVIEW_BASE_URL  e.g. https://api.example.com/v1
  AI_REVIEW_MODEL     the model to review with
  REPO, PR_NUMBER, PR_TITLE, PR_BODY, BASE_SHA, HEAD_SHA  the pull request
  REVIEW_AUTHOR       login that posts reviews (default github-actions[bot]); its
                      earlier comment for the same head commit is updated, not repeated
  DRY_RUN=1           print the comment instead of posting it (and set no status)
  PUBLISH_STATUS=0    post the comment but set no commit status (manual runs)

The result is also published as a `gpt-review` commit status on the head
commit: pending while the review runs, then success or failure.

Exit code 1 when the key is missing, the API fails, the reviewer gives no
verdict, or the verdict is "Blocking issues".
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

MARKER = "<!-- ai-review -->"
MAX_DIFF_CHARS = 150_000
VERDICTS = ("Blocking issues", "Changes requested", "Looks good")
FAILING_VERDICTS = {"Blocking issues"}
RULES_FILE = Path(__file__).with_name("review-prompt.md")
USER_AGENT = "superday-pr-review/1.0"

_LINKED = re.compile(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)", re.IGNORECASE)


def linked_issue_numbers(body: str | None) -> list[int]:
    """Issue numbers the PR body closes (`Closes #12`, `fixes #3`, ...), sorted, no repeats."""
    return sorted({int(n) for n in _LINKED.findall(body or "")})


def truncate_diff(diff: str, limit: int = MAX_DIFF_CHARS) -> str:
    if len(diff) <= limit:
        return diff
    return (
        diff[:limit]
        + f"\n\n[Diff truncated: showing the first {limit:,} of {len(diff):,} characters."
        " Say in the review that the rest was not seen.]"
    )


# The whole line: optional "Verdict:", the verdict, optionally in balanced **bold**, an optional period.
_V = "looks good|changes requested|blocking issues"
_VERDICT_LINE = re.compile(
    rf"^\s*(?:verdict\s*:\s*)?(?:\*\*(?P<bold>{_V})\*\*|(?P<plain>{_V}))\.?\s*$",
    re.IGNORECASE,
)


def _verdict_in(line: str) -> str | None:
    m = _VERDICT_LINE.match(line)
    return _canonical(m.group("bold") or m.group("plain")) if m else None


def _review_lines(review: str) -> list[str]:
    """The review's lines without a marker or heading the model added itself."""
    lines = review.strip().splitlines()
    while lines and (lines[0].strip() in ("", MARKER) or lines[0].lstrip().startswith("#")):
        lines.pop(0)
    return lines


def _canonical(verdict: str) -> str:
    return next(v for v in VERDICTS if v.lower() == verdict.lower())


def verdict_of(review: str) -> str | None:
    """The verdict on the review's first line, or None.

    Fails closed: None when the first line is not exactly a verdict, or when a
    later line is a different verdict on its own.
    """
    # Parse the model's raw output, before any clean-up: the verdict must come first.
    lines = [line for line in review.splitlines() if line.strip()]
    verdict = _verdict_in(lines[0]) if lines else None
    if not verdict:
        return None
    others = {v for line in lines[1:] if (v := _verdict_in(line))}
    return None if others - {verdict} else verdict


def head_tag(head_sha: str) -> str:
    return f"<!-- head: {head_sha} -->"


def inputs_fingerprint(number: str, title: str, body: str, base: str, head: str) -> str:
    """Identifies what was reviewed: the PR, its title and description, base and head.

    Recompute it from the live PR before merging (`gpt_review.py fingerprint`); a
    different value means the result belongs to another PR or to older inputs.
    """
    data = json.dumps([str(number), (title or "").strip(), (body or "").strip(), base, head])
    return hashlib.sha256(data.encode()).hexdigest()[:16]


def inputs_tag(number: str, fingerprint: str) -> str:
    return f"<!-- pr: {number} inputs: {fingerprint} -->"


def truncation_notice(diff_chars: int, limit: int = MAX_DIFF_CHARS) -> str:
    if diff_chars <= limit:
        return ""
    return (
        f"> [!WARNING]\n> The diff ({diff_chars:,} characters) was cut at {limit:,}. The rest was"
        " **not reviewed**: review it by hand before merging.\n\n"
    )


def comment_body(
    review: str, head_sha: str, model: str, diff_chars: int = 0, tag: str = ""
) -> str:
    text = "\n".join(_review_lines(review)).strip()
    meta = f"{MARKER}\n{head_tag(head_sha)}\n" + (f"{tag}\n" if tag else "")
    return (
        f"{meta}## GPT review ({head_sha[:7]})\n\n"
        f"{truncation_notice(diff_chars)}{text}\n\n---\n_Reviewed by `{model}`._\n"
    )


def existing_review_id(
    comments: list[dict], head_sha: str, author: str, tag: str = ""
) -> int | None:
    """Our earlier review comment for this exact head commit (and inputs), if any."""
    for comment in comments:
        lines = (comment.get("body") or "").splitlines()
        # Only the script's own first two lines count, never text the model wrote.
        if (
            (comment.get("user") or {}).get("login") == author
            and lines[:2] == [MARKER, head_tag(head_sha)]
            and (not tag or lines[2:3] == [tag])
        ):
            return comment["id"]
    return None


def build_messages(
    rules: str, title: str, body: str, base: str, head: str, issues: list[str], diff: str
) -> list[dict[str, str]]:
    parts = [
        f"## Pull request: {title}",
        f"Base commit: {base}\nHead commit: {head}",
        "### PR description\n" + (body.strip() or "(empty)"),
        *issues,
        "### Diff (`git diff base...head`)\n```diff\n" + truncate_diff(diff) + "\n```",
    ]
    return [{"role": "system", "content": rules}, {"role": "user", "content": "\n\n".join(parts)}]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects, so the API key is never re-sent to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(newurl, code, f"refusing redirect to {newurl}", headers, fp)


_opener = urllib.request.build_opener(_NoRedirect)


def chat(base_url: str, api_key: str, model: str, messages: list[dict[str, str]]) -> str:
    request = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=json.dumps({"model": model, "messages": messages}).encode(),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            # Some API gateways (Cloudflare error 1010) reject Python's default User-Agent.
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    for attempt in range(3):
        try:
            with _opener.open(request, timeout=600) as response:
                data = json.load(response)
            return data["choices"][0]["message"]["content"]
        except urllib.error.HTTPError as error:
            if error.code < 500 and error.code != 429 or attempt == 2:
                raise RuntimeError(f"Review API returned HTTP {error.code}") from error
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt == 2:
                raise RuntimeError(f"Review API unreachable: {error}") from error
        time.sleep(10 * (attempt + 1))
    raise RuntimeError("unreachable")


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def pr_comments(repo: str, number: str) -> list[dict]:
    comments: list[dict] = []
    for page in range(1, 21):
        batch = json.loads(
            run("gh", "api", f"repos/{repo}/issues/{number}/comments?per_page=100&page={page}")
        )
        comments += batch
        if len(batch) < 100:
            break
    return comments


def post_comment(
    repo: str, number: str, head: str, comment: str, author: str, tag: str = ""
) -> str:
    """Post the review, or update our earlier one for the same head commit (re-runs)."""
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False) as f:
        f.write(comment)
    found = existing_review_id(pr_comments(repo, number), head, author, tag)
    if found:
        args = ("-X", "PATCH", f"repos/{repo}/issues/comments/{found}")
    else:
        args = (f"repos/{repo}/issues/{number}/comments",)
    posted = run("gh", "api", *args, "-F", f"body=@{f.name}")
    try:
        return json.loads(posted).get("html_url", "")
    except (ValueError, AttributeError):
        return ""


def issue_text(repo: str, number: int) -> str:
    try:
        raw = run("gh", "api", f"repos/{repo}/issues/{number}")
    except subprocess.CalledProcessError:
        return f"### Linked issue #{number}\n(could not be read)"
    issue = json.loads(raw)
    return f"### Linked issue #{number}: {issue.get('title', '')}\n{issue.get('body') or ''}"


STATUS_CONTEXT = "gpt-review"


def set_status(repo: str, sha: str, state: str, description: str, url: str = "") -> None:
    """Publish the review's result as a commit status on the exact head commit.

    After a final (success/failure) status, touch $GPT_REVIEW_DONE_FILE so the
    workflow's fallback step knows not to overwrite it.
    """
    args = ["gh", "api", f"repos/{repo}/statuses/{sha}", "-f", f"state={state}"]
    args += ["-f", f"context={STATUS_CONTEXT}", "-f", f"description={description[:140]}"]
    if url:
        args += ["-f", f"target_url={url}"]
    run(*args)
    done = os.environ.get("GPT_REVIEW_DONE_FILE")
    if done and state in ("success", "failure"):
        Path(done).write_text(state)


def review(env: os._Environ | dict) -> tuple[int, str, str]:
    """Run the review. Returns (exit code, status description, comment URL)."""
    key = env.get("AI_REVIEW_API_KEY", "").strip()
    if not key:
        print(
            "::error::Add the AI_REVIEW_API_KEY repository secret"
            " (Settings > Secrets and variables > Actions) to enable the GPT review."
        )
        return 1, "AI_REVIEW_API_KEY is not set", ""
    model, base_url = env["AI_REVIEW_MODEL"], env["AI_REVIEW_BASE_URL"]
    repo, number = env["REPO"], env["PR_NUMBER"]
    base, head = env["BASE_SHA"], env["HEAD_SHA"]
    body = env.get("PR_BODY", "")

    diff = run("git", "diff", f"{base}...{head}")
    issues = [issue_text(repo, n) for n in linked_issue_numbers(body)]
    messages = build_messages(
        RULES_FILE.read_text(), env.get("PR_TITLE", ""), body, base, head, issues, diff
    )
    try:
        text = chat(base_url, key, model, messages)
    except RuntimeError as error:
        print(f"::error::{error}")
        return 1, str(error), ""

    tag = inputs_tag(number, fingerprint_of(env))
    comment = comment_body(text, head, model, diff_chars=len(diff), tag=tag)
    url = ""
    if env.get("DRY_RUN") == "1":
        print(comment)
    else:
        author = env.get("REVIEW_AUTHOR", "github-actions[bot]")
        url = post_comment(repo, number, head, comment, author, tag)

    verdict = verdict_of(text)
    print(f"Verdict: {verdict or 'none'}")
    if verdict is None:
        print("::error::The reviewer gave no verdict; re-run the review.")
        return 1, "No verdict; re-run the review", url
    if verdict in FAILING_VERDICTS:
        print(f"::error::GPT review: {verdict}. Fix the blocking findings and push again.")
        return 1, verdict, url
    note = " (diff truncated: review the rest by hand)" if len(diff) > MAX_DIFF_CHARS else ""
    return 0, verdict + note, url


def fingerprint_of(env) -> str:
    return inputs_fingerprint(
        env.get("PR_NUMBER", ""), env.get("PR_TITLE", ""), env.get("PR_BODY", ""),
        env.get("BASE_SHA", ""), env.get("HEAD_SHA", ""),
    )


def main(argv: list[str] | None = None) -> int:
    env = os.environ
    if (argv or [])[:1] == ["fingerprint"]:
        print(fingerprint_of(env))
        return 0
    # PUBLISH_STATUS=0 is for manual runs outside Actions that can't write statuses.
    publish = env.get("DRY_RUN") != "1" and env.get("PUBLISH_STATUS", "1") != "0"
    repo, head = env.get("REPO", ""), env.get("HEAD_SHA", "")
    # Every status names the PR and the inputs it covers; check both before merging.
    ident = f"PR #{env.get('PR_NUMBER', '')} · inputs {fingerprint_of(env)}"
    if publish:
        # Pending until this run finishes, so an older result never looks current.
        set_status(repo, head, "pending", f"GPT review running · {ident}")
    try:
        code, description, url = review(env)
    except Exception as error:  # noqa: BLE001 - always leave a final status
        print(f"::error::GPT review crashed: {error}")
        code, description, url = 1, "GPT review crashed; see the workflow log", ""
    if publish:
        state = "success" if code == 0 else "failure"
        set_status(repo, head, state, f"{description} · {ident}", url)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
