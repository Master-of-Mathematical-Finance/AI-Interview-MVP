"""Unit tests for gpt_review.py. Run: python -m unittest discover -s .github/review"""

import io
import json
import os
import unittest
import urllib.error
from contextlib import redirect_stdout
from unittest import mock

import gpt_review as g


class LinkedIssues(unittest.TestCase):
    def test_reads_closing_keywords(self):
        body = "Closes #80\nfixes #3, Resolves #12 and closed #3. See #99."
        self.assertEqual(g.linked_issue_numbers(body), [3, 12, 80])

    def test_empty_body(self):
        self.assertEqual(g.linked_issue_numbers(None), [])


class TruncateDiff(unittest.TestCase):
    def test_short_diff_is_unchanged(self):
        self.assertEqual(g.truncate_diff("abc", limit=10), "abc")

    def test_long_diff_is_cut_with_a_note(self):
        out = g.truncate_diff("x" * 50, limit=10)
        self.assertTrue(out.startswith("x" * 10))
        self.assertNotIn("x" * 11, out)
        self.assertIn("Diff truncated", out)
        self.assertIn("10 of 50", out)


class Verdict(unittest.TestCase):
    def test_first_verdict_wins(self):
        self.assertEqual(g.verdict_of("**Changes requested**\n1. ... looks good otherwise"), "Changes requested")
        self.assertEqual(g.verdict_of("Verdict: **Blocking issues**"), "Blocking issues")
        self.assertEqual(g.verdict_of("**looks good**"), "Looks good")

    def test_no_verdict(self):
        self.assertIsNone(g.verdict_of("I reviewed the code."))


class CommentBody(unittest.TestCase):
    def test_starts_with_marker_and_heading(self):
        body = g.comment_body("**Looks good**\n\nNo findings.", "abcdef1234567", "gpt-x")
        self.assertTrue(body.startswith("<!-- ai-review -->\n## GPT review (abcdef1)\n\n**Looks good**"))
        self.assertIn("Reviewed by `gpt-x`", body)

    def test_drops_the_models_own_marker_and_heading(self):
        body = g.comment_body("<!-- ai-review -->\n## Review\n**Looks good**", "abcdef1234567", "m")
        self.assertEqual(body.count("<!-- ai-review -->"), 1)
        self.assertNotIn("## Review", body)


class Messages(unittest.TestCase):
    def test_rules_are_the_system_message_and_the_diff_is_included(self):
        msgs = g.build_messages("RULES", "Title", "Closes #1", "b" * 40, "h" * 40, ["### Linked issue #1"], "+x")
        self.assertEqual(msgs[0], {"role": "system", "content": "RULES"})
        user = msgs[1]["content"]
        for part in ("## Pull request: Title", "Closes #1", "### Linked issue #1", "```diff\n+x\n```"):
            self.assertIn(part, user)


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def reply(text):
    return FakeResponse(json.dumps({"choices": [{"message": {"content": text}}]}).encode())


class Chat(unittest.TestCase):
    def test_posts_to_chat_completions_with_the_model_and_key(self):
        with mock.patch("urllib.request.urlopen", return_value=reply("ok")) as urlopen:
            self.assertEqual(g.chat("https://api.example/v1/", "k", "m", [{"role": "user", "content": "hi"}]), "ok")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.example/v1/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer k")
        self.assertEqual(json.loads(request.data)["model"], "m")
        self.assertEqual(request.get_header("User-agent"), "superday-pr-review/1.0")

    def test_client_errors_are_not_retried(self):
        error = urllib.error.HTTPError("u", 401, "no", {}, None)
        with mock.patch("urllib.request.urlopen", side_effect=error) as urlopen:
            with self.assertRaisesRegex(RuntimeError, "HTTP 401"):
                g.chat("https://api.example/v1", "k", "m", [])
        self.assertEqual(urlopen.call_count, 1)

    def test_server_errors_are_retried(self):
        error = urllib.error.HTTPError("u", 502, "bad", {}, None)
        with mock.patch("urllib.request.urlopen", side_effect=[error, reply("ok")]), mock.patch("time.sleep"):
            self.assertEqual(g.chat("https://api.example/v1", "k", "m", []), "ok")


ENV = {
    "AI_REVIEW_API_KEY": "k",
    "AI_REVIEW_BASE_URL": "https://api.example/v1",
    "AI_REVIEW_MODEL": "m",
    "REPO": "o/r",
    "PR_NUMBER": "5",
    "PR_TITLE": "T",
    "PR_BODY": "",
    "BASE_SHA": "b" * 40,
    "HEAD_SHA": "h" * 40,
    "DRY_RUN": "1",
}


class Main(unittest.TestCase):
    def run_main(self, review, env=ENV):
        out = io.StringIO()
        with (
            mock.patch.dict(os.environ, env, clear=True),
            mock.patch.object(g, "run", return_value="+diff"),
            mock.patch.object(g, "chat", return_value=review),
            redirect_stdout(out),
        ):
            code = g.main()
        return code, out.getvalue()

    def test_missing_key_fails_with_a_clear_message(self):
        code, out = self.run_main("", {**ENV, "AI_REVIEW_API_KEY": ""})
        self.assertEqual(code, 1)
        self.assertIn("Add the AI_REVIEW_API_KEY repository secret", out)

    def test_blocking_issues_fail_the_check(self):
        self.assertEqual(self.run_main("**Blocking issues**\n1. bug")[0], 1)

    def test_looks_good_and_changes_requested_pass(self):
        self.assertEqual(self.run_main("**Looks good**")[0], 0)
        self.assertEqual(self.run_main("**Changes requested**\n1. nit")[0], 0)

    def test_no_verdict_fails(self):
        self.assertEqual(self.run_main("Some text")[0], 1)

    def test_posts_one_marked_comment(self):
        with mock.patch.dict(os.environ, {**ENV, "DRY_RUN": "0"}, clear=True), mock.patch.object(
            g, "chat", return_value="**Looks good**"
        ), mock.patch.object(g, "run", return_value="+diff") as run, redirect_stdout(io.StringIO()):
            self.assertEqual(g.main(), 0)
        post = run.call_args_list[-1].args
        self.assertEqual(post[:3], ("gh", "api", "repos/o/r/issues/5/comments"))
        with open(post[-1].removeprefix("body=@")) as f:
            self.assertTrue(f.read().startswith("<!-- ai-review -->\n## GPT review (hhhhhhh)"))


if __name__ == "__main__":
    unittest.main()
