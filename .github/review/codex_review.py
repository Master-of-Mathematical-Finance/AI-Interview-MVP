"""Review a pull request with Codex and post the result as a PR comment.

Runs in .github/workflows/codex-review.yml. It reaches the model through the
official Codex CLI (`codex exec`), pointed at the review API as a custom model
provider: the API account accepts only Codex official clients. Otherwise it uses
only the standard library plus the `gh` CLI.

The PR's text and diff are untrusted input to an agent that can run tools, so
the agent is never given anything worth stealing: Codex gets a throwaway token
for a local forwarder (`KeyProxy`) that swaps in the real key, it runs as a
separate unprivileged user (`CODEX_RUN_AS`) with a clean environment, so it
can't read this process's environment, and the reply is scrubbed of the key and
the GitHub token before it is printed or posted.

Settings come from the environment:
  CODEX_API_KEY   secret key for the API (a secret of the codex-review environment, never committed)
  CODEX_BASE_URL  e.g. https://api.example.com/v1
  CODEX_MODEL     the model to review with
  CODEX_BIN           the Codex CLI to run (default `codex` on the PATH)
  CODEX_RUN_AS        the unprivileged user to run Codex as (via `sudo -n -u`);
                      unset runs it as this user (local runs only)
  REPO, PR_NUMBER, PR_TITLE, PR_BODY, BASE_SHA, HEAD_SHA  the pull request
  REVIEW_AUTHOR       login that posts reviews (default github-actions[bot]); its
                      earlier comment for the same head commit is updated, not repeated
  DRY_RUN=1           print the comment instead of posting it (and set no status)
  PUBLISH_STATUS=0    post the comment but set no commit status (manual runs)

The result is also published as a `codex-review` commit status on the head
commit: pending while the review runs, then success or failure.

Exit code 1 when the key is missing, the API fails, the reviewer gives no
verdict, or the verdict is "Blocking issues".
"""

from __future__ import annotations

import codecs
import hashlib
import http.server
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

MARKER = "<!-- codex-review -->"
MAX_DIFF_CHARS = 300_000
VERDICTS = ("Blocking issues", "Changes requested", "Looks good")
FAILING_VERDICTS = {"Blocking issues"}
RULES_FILE = Path(__file__).with_name("review-prompt.md")
# How long one Codex run may take, and how many runs to try.
CODEX_TIMEOUT_S = 600  # 3 runs plus the retry sleeps fit in the job's timeout-minutes
CODEX_ATTEMPTS = 3
# The environment variable Codex reads its (throwaway) token for the local forwarder from.
TOKEN_VARIABLE = "REVIEW_PROXY_TOKEN"
# Headers that belong to one connection, not to the request being forwarded.
_HOP_HEADERS = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te",
    "trailer", "transfer-encoding", "upgrade", "host", "content-length", "authorization",
}

# The forms the linked-issue gate accepts: `#12`, `owner/repo#12` and an issue URL.
_LINKED = re.compile(
    r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+"
    r"(?:https://github\.com/([\w.-]+/[\w.-]+)/issues/|([\w.-]+/[\w.-]+)#|#)(\d+)\b",
    re.IGNORECASE,
)


_NOT_PROSE = re.compile(r"(?ms)^\s*(```|~~~).*?^\s*\1[^\n]*$|<!--.*?-->|`[^`\n]*`")


def _prose(body: str) -> str:
    """The body without fenced code, inline code and HTML comments: examples
    there close nothing, as GitHub and the linked-issue gate agree."""
    return _NOT_PROSE.sub(" ", body)


def linked_issue_numbers(body: str | None, repo: str = "") -> list[int]:
    """Issue numbers of this repo the PR body closes (`Closes #12`, `fixes o/r#3`,
    an issue URL, ...), sorted, no repeats."""
    found = set()
    for url_repo, short_repo, number in _LINKED.findall(_prose(body or "")):
        other = url_repo or short_repo
        if not other or other.lower() == repo.lower():
            found.add(int(number))
    return sorted(found)


# Files the diff sends last: lockfiles and other generated files say little to a reviewer.
_GENERATED = re.compile(r"(^|/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|uv\.lock)$|\.lock$")
# Test files: sent after the source they test, so a cut lands in tests first.
_TEST = re.compile(
    r"(^|/)(tests?|__tests__|fixtures)/"
    r"|(^|/)(test_[^/]*\.py|[^/]*_test\.py|conftest\.py)$"
    r"|\.(test|spec)\.[cm]?[jt]sx?$"
    r"|\.test\.sql$"
)


def _file_rank(path: str) -> int:
    """0 for source, 1 for tests, 2 for lockfiles and generated files."""
    if _GENERATED.search(path):
        return 2
    if _TEST.search(path):
        return 1
    return 0


# `diff --git a/<path> b/<path>`; git C-quotes a path with tabs, quotes,
# backslashes or (by default) non-ASCII characters: `"b/caf\303\251.ts"`.
_QUOTED = r'"(?:[^"\\]|\\.)*"'
_DIFF_HEADER = re.compile(rf'diff --git (?:{_QUOTED}|a/.*?) (?P<b>{_QUOTED}|b/.*)$')


def _unquote(path: str) -> str:
    """A path as git wrote it, with its C-quoting (if any) undone."""
    if path.startswith('"') and path.endswith('"') and len(path) > 1:
        return codecs.escape_decode(path[1:-1].encode("utf-8"))[0].decode("utf-8", "replace")
    return path


def diff_path(header: str) -> str:
    """The changed file's path (its `b/` side) from a `diff --git` line, with
    git's C-quoting undone. Unquoted, the old and new paths of a file that kept
    its name are the same, so the line splits exactly in the middle, even when
    the name holds " b/"; a rename is read from its `rename to` line
    (`chunk_path`)."""
    rest = header[len("diff --git ") :] if header.startswith("diff --git ") else header
    half = (len(rest) - 1) // 2
    if len(rest) % 2 == 1 and rest[half] == " ":
        a, b = rest[:half], rest[half + 1 :]
        if a.startswith("a/") and b.startswith("b/") and a[2:] == b[2:]:
            return b[2:]
    match = _DIFF_HEADER.match(header)
    if not match:
        return header
    return _unquote(match["b"])[2:]


def chunk_path(chunk: str) -> str:
    """The path one file's part of the diff changes: the `rename to` or `copy
    to` target when git gives one (unambiguous, unlike the header), else the
    header's `b/` side."""
    lines = chunk.split("\n")
    for line in lines[1:]:
        if line.startswith(("--- ", "+++ ", "@@", "Binary files ")):
            break
        for prefix in ("rename to ", "copy to "):
            if line.startswith(prefix):
                return _unquote(line[len(prefix) :])
    return diff_path(lines[0])


def order_diff(diff: str) -> str:
    """The diff with source files first, then tests, then lockfiles, each group
    in `git diff`'s own order, so a cut (`truncate_diff`) drops the least useful
    parts. Text before the first file is kept first."""
    chunks = re.split(r"(?m)^(?=diff --git )", diff)
    head, files = (chunks[0], chunks[1:]) if not chunks[0].startswith("diff --git ") else ("", chunks)

    ordered = sorted(files, key=lambda chunk: _file_rank(chunk_path(chunk)))
    # Only the input's last block can lack a final newline: if it moved, end its
    # line, so it can't run into the next block's header.
    return head + "".join(
        chunk if chunk.endswith("\n") or i == len(ordered) - 1 else chunk + "\n"
        for i, chunk in enumerate(ordered)
    )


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


def _count_line(name: str) -> re.Pattern:
    return re.compile(rf"(?im)^\s*[-*]\s*\**\s*{name}\s*\**\s*:\s*\**\s*(\d+)\b")


_REQUIRED_SECTIONS = ("critical", "warning", "acceptance criteria", "summary")
_SECTION = re.compile(r"(?m)^#{2,4}\s+(.+?)\s*$")


def summary_counts(review: str) -> dict[str, int] | None:
    """The Critical and Warning counts from the reply's Summary section, or None
    when it has no Summary with both: a reply without its report can't pass."""
    match = re.search(r"(?im)^#{2,4}\s+\**summary\**\s*$", review)
    if not match:
        return None
    counts = {}
    for name in ("Critical", "Warning"):
        found = _count_line(name).search(review, match.end())
        if not found:
            return None
        counts[name] = int(found.group(1))
    return counts


def has_critical(review: str) -> bool:
    """Whether the reply lists a Critical finding (anything but "None." under its
    Critical heading, or a non-zero Critical count in the summary), whatever its
    verdict says: a Critical finding fails the review even under a passing verdict."""
    counts = summary_counts(review)
    if counts and counts["Critical"] > 0:
        return True
    headings = list(_SECTION.finditer(review))
    for i, heading in enumerate(headings):
        if heading.group(1).strip("*: ").lower().startswith("critical"):
            end = headings[i + 1].start() if i + 1 < len(headings) else len(review)
            content = review[heading.end():end].strip().strip(".*_ ").lower()
            if content and content != "none":
                return True
    return False


def report_problem(review: str, verdict: str) -> str | None:
    """Why a reply with a passing verdict can't pass, or None: every section of
    the template, the Summary counts, no Critical finding, counts that agree."""
    headings = {h.group(1).strip("*: ").lower() for h in _SECTION.finditer(review)}
    missing = [name for name in _REQUIRED_SECTIONS if name not in headings]
    if missing:
        return f"incomplete report (no {', '.join(missing)} section)"
    counts = summary_counts(review)
    if counts is None:
        return "incomplete report (no Summary counts)"
    if has_critical(review):
        return "a Critical finding is listed"
    if (verdict == "Looks good") != (counts["Warning"] == 0):
        return "the verdict contradicts the Warning count"
    return None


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

    Recompute it from the live PR before merging (`codex_review.py fingerprint`); a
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
        f"{meta}## Codex review ({head_sha[:7]})\n\n"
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


# Who may answer a finding: people with write access, never any passer-by.
_MAINTAINERS = {"OWNER", "MEMBER", "COLLABORATOR"}
# After this many Blocking reviews of earlier heads, a Blocking result goes to the owner.
MAX_BLOCKING_ROUNDS = 2
MAX_CONTEXT_CHARS = 4000


def _review_of(comment: dict, author: str) -> str | None:
    """The review text of one of our review comments, or None for any other comment."""
    lines = (comment.get("body") or "").splitlines()
    if (comment.get("user") or {}).get("login") != author or lines[:1] != [MARKER]:
        return None
    return "\n".join(line for line in lines[1:] if not line.startswith("<!-- "))


def _earlier_reviews(comments: list[dict], head_sha: str, author: str) -> list[tuple[dict, str]]:
    """Our reviews of other heads (this head's own comment is the one being replaced)."""
    found = []
    for comment in comments:
        text = _review_of(comment, author)
        if text is not None and head_tag(head_sha) not in (comment.get("body") or ""):
            found.append((comment, text))
    return found


def blocking_rounds(comments: list[dict], head_sha: str, author: str) -> int:
    """How many earlier heads Codex reviewed as Blocking issues."""
    count = 0
    for _, text in _earlier_reviews(comments, head_sha, author):
        body = text.split("\n", 1)[1] if text.startswith("## Codex review") else text
        count += verdict_of(body) == "Blocking issues"
    return count


def conversation(comments: list[dict], head_sha: str, author: str) -> str:
    """Earlier Codex reviews and the maintainers' answers, oldest first, for the
    prompt: a finding already answered is weighed against its answer."""
    earlier = {id(c) for c, _ in _earlier_reviews(comments, head_sha, author)}
    parts = []
    for comment in comments:
        body = comment.get("body") or ""
        if id(comment) in earlier:
            parts.append(_review_of(comment, author)[:MAX_CONTEXT_CHARS])
        elif _review_of(comment, author) is None and comment.get("author_association") in _MAINTAINERS:
            who = (comment.get("user") or {}).get("login", "")
            parts.append(f"#### Answer by {who}\n{body[:MAX_CONTEXT_CHARS]}")
    return "\n\n".join(parts)


def _diff_for_prompt(diff: str) -> str:
    """The diff reordered (`order_diff`), cut only if the diff as given is over the
    limit: a newline the reordering adds can't push an at-limit diff over it."""
    ordered = order_diff(diff)
    if len(diff) <= MAX_DIFF_CHARS:
        return ordered
    return truncate_diff(ordered)


def build_messages(
    rules: str, title: str, body: str, base: str, head: str, issues: list[str], diff: str,
    history: str = "",
) -> list[dict[str, str]]:
    parts = [
        f"## Pull request: {title}",
        f"Base commit: {base}\nHead commit: {head}",
        "### PR description\n" + (body.strip() or "(empty)"),
        *issues,
        *(["### Earlier reviews and answers (earlier heads of this PR)\n" + history] if history else []),
        "### Diff (`git diff base...head`; source files first, then tests, then lockfiles)\n"
        "```diff\n" + _diff_for_prompt(diff) + "\n```",
    ]
    return [{"role": "system", "content": rules}, {"role": "user", "content": "\n\n".join(parts)}]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects, so the API key is never re-sent to another host."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(newurl, code, f"refusing redirect to {newurl}", headers, fp)


_opener = urllib.request.build_opener(_NoRedirect)


class KeyProxy:
    """A forwarder on 127.0.0.1 between Codex and the review API.

    Codex authenticates to it with a random per-run token; the forwarder checks
    that token, replaces it with the real key and relays the request to the API
    under `/v1`, then streams the answer back. Codex's own headers go through
    unchanged, so the API still sees the official client. The real key never
    enters Codex's process, environment or files."""

    def __init__(self, base_url: str, api_key: str):
        if not base_url.startswith("https://"):
            raise RuntimeError("CODEX_BASE_URL must be an https:// URL")
        self.upstream = base_url.rstrip("/")
        self.api_key = api_key
        self.token = secrets.token_hex(24)
        self._server: http.server.ThreadingHTTPServer | None = None

    @property
    def url(self) -> str:
        assert self._server is not None
        return f"http://127.0.0.1:{self._server.server_address[1]}/v1"

    def __enter__(self) -> "KeyProxy":
        proxy = self

        class Handler(http.server.BaseHTTPRequestHandler):
            # HTTP/1.0: each answer ends when the connection closes, so a stream
            # is relayed as it arrives.
            protocol_version = "HTTP/1.0"

            def do_POST(self):
                self._forward()

            do_GET = do_POST

            def log_message(self, *args):
                pass

            def _forward(self):
                if self.headers.get("Authorization") != f"Bearer {proxy.token}":
                    self.send_error(403)
                    return
                if not (self.path == "/v1" or self.path.startswith("/v1/")):
                    self.send_error(404)
                    return
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else None
                headers = {k: v for k, v in self.headers.items() if k.lower() not in _HOP_HEADERS}
                headers["Authorization"] = f"Bearer {proxy.api_key}"
                request = urllib.request.Request(
                    proxy.upstream + self.path[len("/v1") :], data=body, headers=headers,
                    method=self.command,
                )
                try:
                    upstream = _opener.open(request, timeout=CODEX_TIMEOUT_S)
                except urllib.error.HTTPError as error:
                    upstream = error
                except (urllib.error.URLError, TimeoutError, OSError):
                    self.send_error(502)
                    return
                with upstream:
                    self.send_response(upstream.status if hasattr(upstream, "status") else upstream.code)
                    for name, value in upstream.headers.items():
                        if name.lower() not in _HOP_HEADERS:
                            self.send_header(name, value)
                    self.end_headers()
                    source = upstream.fp if isinstance(upstream, urllib.error.HTTPError) else upstream
                    read = getattr(source, "read1", None) or source.read
                    while chunk := read(65536):
                        self.wfile.write(chunk)
                        self.wfile.flush()

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()


def codex_config(proxy_url: str, model: str) -> str:
    """Codex's config: the owner's provider settings (aicode007, high reasoning
    effort and verbosity), with the local forwarder as its base URL, read-only,
    no approvals. It names the token's variable; no secret is written to it.
    The owner's `requires_openai_auth` is left out: the forwarder adds the key.
    Strings are JSON-quoted, which TOML reads as basic strings."""
    return "\n".join(
        [
            f"model = {json.dumps(model)}",
            'model_provider = "aicode007"',
            'model_reasoning_effort = "high"',
            'model_verbosity = "high"',
            'approval_policy = "never"',
            'sandbox_mode = "read-only"',
            "",
            "[model_providers.aicode007]",
            'name = "OpenAI"',
            f"base_url = {json.dumps(proxy_url)}",
            f"env_key = {json.dumps(TOKEN_VARIABLE)}",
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


def _redact(text: str, *hidden: str) -> str:
    for secret in hidden:
        if secret:
            text = text.replace(secret, "***")
    return text


def _secrets(api_key: str) -> tuple[str, ...]:
    """Everything a reply must never carry: the API key and any GitHub token."""
    names = ("GH_TOKEN", "GITHUB_TOKEN")
    return (api_key, *(os.environ.get(name, "") for name in names))


def codex_command(binary: str, home: str, work: str, reply: Path, env: dict[str, str]) -> list[str]:
    """`codex exec` on the prompt from stdin, read-only, from an empty directory.
    With CODEX_RUN_AS it runs as that user through `sudo -n` with only `env`."""
    command = [
        binary, "exec", "--ephemeral", "--skip-git-repo-check",
        "--sandbox", "read-only", "--cd", work,
        "--output-last-message", str(reply), "-",
    ]
    run_as = os.environ.get("CODEX_RUN_AS", "")
    if run_as:
        assignments = [f"{name}={value}" for name, value in env.items()]
        command = ["sudo", "-n", "-u", run_as, "--", "env", "-i", *assignments, *command]
    return command


def chat(base_url: str, api_key: str, model: str, messages: list[dict[str, str]]) -> str:
    """The model's reply to the messages, through `codex exec`.

    Each run gets a throwaway CODEX_HOME holding only the config above and an
    empty working directory, so the reviewer sees nothing but the prompt. The
    prompt goes in on stdin (`-`) and the final message comes back through
    `--output-last-message`. A failed run is retried; its error output is shown
    with secrets masked."""
    prompt = codex_prompt(messages)
    binary = os.environ.get("CODEX_BIN", "codex")
    run_as = os.environ.get("CODEX_RUN_AS", "")
    hidden = _secrets(api_key)
    error = "no output"
    with KeyProxy(base_url, api_key) as proxy:
        config = codex_config(proxy.url, model)
        for attempt in range(CODEX_ATTEMPTS):
            home, work = tempfile.mkdtemp(prefix="codex-home-"), tempfile.mkdtemp(prefix="codex-work-")
            try:
                if run_as:  # the reviewer user writes its state and reply here
                    os.chmod(home, 0o777)
                    os.chmod(work, 0o755)
                Path(home, "config.toml").write_text(config)
                reply = Path(home, "reply.md")
                env = {
                    "PATH": os.environ.get("PATH", ""),
                    "HOME": home,
                    "CODEX_HOME": home,
                    "NO_PROXY": "127.0.0.1,localhost",
                    TOKEN_VARIABLE: proxy.token,
                }
                command = codex_command(binary, home, work, reply, env)
                try:
                    done = subprocess.run(
                        command, input=prompt, env=env, capture_output=True, text=True,
                        timeout=CODEX_TIMEOUT_S,
                    )
                except subprocess.TimeoutExpired:
                    error = f"timed out after {CODEX_TIMEOUT_S} s"
                    if run_as:
                        # The timeout kills only sudo, not Codex under it: end every
                        # process of the reviewer user before the next attempt.
                        subprocess.run(["sudo", "-n", "pkill", "-KILL", "-u", run_as], check=False)
                except OSError as exc:
                    raise RuntimeError(f"Codex CLI could not start: {exc.strerror}") from None
                else:
                    text = reply.read_text().strip() if reply.exists() else ""
                    if done.returncode == 0 and text:
                        return _redact(text, *hidden)
                    lines = (done.stderr or done.stdout or "").strip().splitlines()
                    error = f"exit {done.returncode}: {lines[-1] if lines else 'no output'}"
            finally:
                for path in (home, work):
                    shutil.rmtree(path, ignore_errors=True)
                    if run_as and os.path.exists(path):  # files the reviewer user made
                        subprocess.run(["sudo", "-n", "rm", "-rf", "--", path], check=False)
            if attempt < CODEX_ATTEMPTS - 1:
                time.sleep(10 * (attempt + 1))
    raise RuntimeError(_redact(f"Codex review failed ({error})", *hidden))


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
    # Matched by head only: a re-run for new inputs replaces the comment, new tag included.
    found = existing_review_id(pr_comments(repo, number), head, author)
    if found:
        args = ("-X", "PATCH", f"repos/{repo}/issues/comments/{found}")
    else:
        args = (f"repos/{repo}/issues/{number}/comments",)
    posted = run("gh", "api", *args, "-F", f"body=@{f.name}")
    try:
        return json.loads(posted).get("html_url", "")
    except (ValueError, AttributeError):
        return ""


def issue_text(repo: str, number: int) -> str | None:
    """The linked issue for the prompt, or None when it can't be read."""
    try:
        raw = run("gh", "api", f"repos/{repo}/issues/{number}")
    except subprocess.CalledProcessError:
        return None
    issue = json.loads(raw)
    return f"### Linked issue #{number}: {issue.get('title', '')}\n{issue.get('body') or ''}"


STATUS_CONTEXT = "codex-review"


def set_status(repo: str, sha: str, state: str, description: str, url: str = "") -> None:
    """Publish the review's result as a commit status on the exact head commit.

    After a final (success/failure) status, touch $CODEX_REVIEW_DONE_FILE so the
    workflow's fallback step knows not to overwrite it.
    """
    args = ["gh", "api", f"repos/{repo}/statuses/{sha}", "-f", f"state={state}"]
    args += ["-f", f"context={STATUS_CONTEXT}", "-f", f"description={description[:140]}"]
    if url:
        args += ["-f", f"target_url={url}"]
    run(*args)
    done = os.environ.get("CODEX_REVIEW_DONE_FILE")
    if done and state in ("success", "failure"):
        Path(done).write_text(state)


def review(env: os._Environ | dict) -> tuple[int, str, str]:
    """Run the review. Returns (exit code, status description, comment URL)."""
    key = env.get("CODEX_API_KEY", "").strip()
    if not key:
        print(
            "::error::Add the CODEX_API_KEY secret to the codex-review environment"
            " (Settings > Environments; deployment branches: the default branch only)."
        )
        return 1, "CODEX_API_KEY is not set", ""
    model, base_url = env["CODEX_MODEL"], env["CODEX_BASE_URL"]
    repo, number = env["REPO"], env["PR_NUMBER"]
    base, head = env["BASE_SHA"], env["HEAD_SHA"]
    body = env.get("PR_BODY", "")

    diff = run("git", "diff", f"{base}...{head}")
    numbers = linked_issue_numbers(body, repo)
    issues = [issue_text(repo, n) for n in numbers]
    unread = [n for n, text in zip(numbers, issues) if text is None]
    if unread:
        print(f"::error::Could not read linked issue(s) {unread}; re-run the review.")
        return 1, "Linked issue could not be read; re-run the review", ""
    author = env.get("REVIEW_AUTHOR", "github-actions[bot]")
    try:
        comments = pr_comments(repo, number)
    except (subprocess.CalledProcessError, ValueError):
        comments = []  # no history: the review is only stricter
    messages = build_messages(
        RULES_FILE.read_text(), env.get("PR_TITLE", ""), body, base, head, issues, diff,
        conversation(comments, head, author),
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
        url = post_comment(repo, number, head, comment, author, tag)

    verdict = verdict_of(text)
    print(f"Verdict: {verdict or 'none'}")
    if verdict is None:
        print("::error::The reviewer gave no verdict; re-run the review.")
        return 1, "No verdict; re-run the review", url
    problem = None if verdict in FAILING_VERDICTS else report_problem(text, verdict)
    if problem:
        print(f"::error::Codex review: {problem}; it can't pass.")
        return 1, f"Failed: {problem}", url
    rounds = blocking_rounds(comments, head, author)
    if verdict in FAILING_VERDICTS and rounds >= MAX_BLOCKING_ROUNDS:
        # Two Blocking rounds already: stop the loop and hand the call to the owner.
        print(f"::warning::Codex review: {verdict} after {rounds} rounds; the owner decides.")
        return 0, f"Owner decides: {verdict} after {rounds} rounds", url
    if verdict in FAILING_VERDICTS:
        print(f"::error::Codex review: {verdict}. Fix the blocking findings and push again.")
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
        set_status(repo, head, "pending", f"Codex review running · {ident}")
    try:
        code, description, url = review(env)
    except Exception as error:  # noqa: BLE001 - always leave a final status
        print(f"::error::Codex review crashed: {error}")
        code, description, url = 1, "Codex review crashed; see the workflow log", ""
    if publish:
        state = "success" if code == 0 else "failure"
        set_status(repo, head, state, f"{description} · {ident}", url)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
