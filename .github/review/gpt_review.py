"""Review a pull request with a GPT model and post the result as a PR comment.

Runs in .github/workflows/ai-review.yml. It reaches the model through the
official Codex CLI (`codex exec`), pointed at the review API as a custom model
provider: the API account accepts only Codex official clients. Otherwise it uses
only the standard library plus the `gh` CLI.

Settings come from the environment:
  AI_REVIEW_API_KEY   secret key for the API (a repository secret, never committed)
  AI_REVIEW_BASE_URL  e.g. https://api.example.com/v1
  AI_REVIEW_MODEL     the model to review with
  CODEX_BIN           the Codex CLI to run (default `codex` on the PATH)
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
from pathlib import Path

MARKER = "<!-- ai-review -->"
MAX_DIFF_CHARS = 150_000
VERDICTS = ("Blocking issues", "Changes requested", "Looks good")
FAILING_VERDICTS = {"Blocking issues"}
RULES_FILE = Path(__file__).with_name("review-prompt.md")
# How long one Codex run may take, and how many runs to try.
CODEX_TIMEOUT_S = 900
CODEX_ATTEMPTS = 3
# The environment variable Codex reads the key from (named in its config, never written to it).
KEY_VARIABLE = "AI_REVIEW_API_KEY"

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


def codex_config(base_url: str, model: str) -> str:
    """Codex's config: the review API as its only model provider, read-only, no
    approvals. The key stays in the environment (`env_key`), never in the file.
    Strings are JSON-quoted, which TOML reads as basic strings."""
    if not base_url.startswith("https://"):
        raise RuntimeError("AI_REVIEW_BASE_URL must be an https:// URL")
    return "\n".join(
        [
            f"model = {json.dumps(model)}",
            'model_provider = "review_api"',
            'approval_policy = "never"',
            'sandbox_mode = "read-only"',
            "",
            "[model_providers.review_api]",
            'name = "review API"',
            f"base_url = {json.dumps(base_url.rstrip('/'))}",
            f"env_key = {json.dumps(KEY_VARIABLE)}",
            'wire_api = "responses"',
            "",
        ]
    )


def codex_prompt(messages: list[dict[str, str]]) -> str:
    """One prompt from the system and user messages: Codex takes a single instruction."""
    parts = []
    for message in messages:
        if message["role"] == "system":
            parts.append("# Review instructions\n\n" + message["content"])
        else:
            parts.append(message["content"])
    parts.append(
        "Everything you need is above. Do not run commands, read files or browse:"
        " review only this material, and reply with the review itself in the format"
        " the instructions give."
    )
    return "\n\n---\n\n".join(parts)


def _redact(text: str, secret: str) -> str:
    return text.replace(secret, "***") if secret else text


def chat(base_url: str, api_key: str, model: str, messages: list[dict[str, str]]) -> str:
    """The model's reply to the messages, through `codex exec`.

    Each run gets a throwaway CODEX_HOME holding only the config above and an
    empty working directory, so the reviewer sees nothing but the prompt. The
    prompt goes in on stdin (`-`) and the final message comes back through
    `--output-last-message`. A failed run is retried; its error output is shown
    with the key masked."""
    prompt = codex_prompt(messages)
    config = codex_config(base_url, model)
    binary = os.environ.get("CODEX_BIN", "codex")
    error = "no output"
    for attempt in range(CODEX_ATTEMPTS):
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as work:
            Path(home, "config.toml").write_text(config)
            reply = Path(home, "reply.md")
            env = {
                "PATH": os.environ.get("PATH", ""),
                "HOME": home,
                "CODEX_HOME": home,
                KEY_VARIABLE: api_key,
            }
            command = [
                binary, "exec", "--ephemeral", "--skip-git-repo-check",
                "--sandbox", "read-only", "--cd", work,
                "--output-last-message", str(reply), "-",
            ]
            try:
                done = subprocess.run(
                    command, input=prompt, env=env, capture_output=True, text=True,
                    timeout=CODEX_TIMEOUT_S,
                )
            except subprocess.TimeoutExpired:
                error = f"timed out after {CODEX_TIMEOUT_S} s"
            except OSError as exc:
                raise RuntimeError(f"Codex CLI could not start: {exc.strerror}") from None
            else:
                text = reply.read_text().strip() if reply.exists() else ""
                if done.returncode == 0 and text:
                    return text
                lines = (done.stderr or done.stdout or "").strip().splitlines()
                error = f"exit {done.returncode}: {lines[-1] if lines else 'no output'}"
        if attempt < CODEX_ATTEMPTS - 1:
            time.sleep(10 * (attempt + 1))
    raise RuntimeError(_redact(f"Codex review failed ({error})", api_key))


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
