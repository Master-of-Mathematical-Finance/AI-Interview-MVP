"""Unit tests for gpt_review.py. Run: python -m unittest discover -s .github/review"""

import io
import json
import os
import subprocess
import tempfile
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
    def test_reads_the_verdict_on_the_first_line(self):
        self.assertEqual(g.verdict_of("**Changes requested**\n1. nit; looks good otherwise"), "Changes requested")
        self.assertEqual(g.verdict_of("Verdict: **Blocking issues**\n1. bug"), "Blocking issues")
        self.assertEqual(g.verdict_of("\n**looks good**."), "Looks good")
        self.assertEqual(g.verdict_of("Changes requested\n1. nit"), "Changes requested")

    def test_malformed_verdicts_fail_closed(self):
        self.assertIsNone(g.verdict_of("## Review\n\n**Looks good**"))  # heading first
        self.assertIsNone(g.verdict_of("**Looks good*"))  # unbalanced bold
        self.assertIsNone(g.verdict_of("Looks good**"))
        self.assertIsNone(g.verdict_of("**Looks good**, mostly"))

    def test_no_verdict(self):
        self.assertIsNone(g.verdict_of("I reviewed the code."))
        self.assertIsNone(g.verdict_of(""))

    def test_a_verdict_phrase_in_prose_does_not_count(self):
        self.assertIsNone(g.verdict_of("The change looks good to me.\n**Blocking issues**"))
        self.assertIsNone(g.verdict_of("Overall this looks good"))

    def test_conflicting_verdict_lines_fail_closed(self):
        self.assertIsNone(g.verdict_of("**Looks good**\n\n1. ...\n\n**Blocking issues**"))
        self.assertEqual(g.verdict_of("**Looks good**\n\n**Looks good**"), "Looks good")


class CommentBody(unittest.TestCase):
    def test_starts_with_marker_and_heading_and_tags_the_full_head(self):
        body = g.comment_body("**Looks good**\n\nNo findings.", "abcdef1234567", "gpt-x")
        self.assertTrue(
            body.startswith("<!-- ai-review -->\n<!-- head: abcdef1234567 -->\n## GPT review (abcdef1)\n\n**Looks good**")
        )
        self.assertIn("Reviewed by `gpt-x`", body)

    def test_drops_the_models_own_marker_and_heading(self):
        body = g.comment_body("<!-- ai-review -->\n## Review\n**Looks good**", "abcdef1234567", "m")
        self.assertEqual(body.count("<!-- ai-review -->"), 1)
        self.assertNotIn("## Review", body)


class Fingerprint(unittest.TestCase):
    base = ("5", "Title", "Body", "b" * 40, "h" * 40)

    def test_same_inputs_same_fingerprint(self):
        self.assertEqual(g.inputs_fingerprint(*self.base), g.inputs_fingerprint(*self.base))
        # Surrounding whitespace doesn't count (shells and the API trim it differently).
        self.assertEqual(g.inputs_fingerprint("5", " Title ", "Body\n", "b" * 40, "h" * 40), g.inputs_fingerprint(*self.base))

    def test_another_pr_with_the_same_head_differs(self):
        self.assertNotEqual(g.inputs_fingerprint("6", *self.base[1:]), g.inputs_fingerprint(*self.base))

    def test_a_same_head_edit_or_retarget_differs(self):
        fp = g.inputs_fingerprint(*self.base)
        self.assertNotEqual(g.inputs_fingerprint("5", "Title", "Body edited", "b" * 40, "h" * 40), fp)
        self.assertNotEqual(g.inputs_fingerprint("5", "New title", "Body", "b" * 40, "h" * 40), fp)
        self.assertNotEqual(g.inputs_fingerprint("5", "Title", "Body", "c" * 40, "h" * 40), fp)

    def test_cli_prints_the_fingerprint_of_the_live_pr(self):
        env = {"PR_NUMBER": "5", "PR_TITLE": "Title", "PR_BODY": "Body", "BASE_SHA": "b" * 40, "HEAD_SHA": "h" * 40}
        out = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), redirect_stdout(out):
            self.assertEqual(g.main(["fingerprint"]), 0)
        self.assertEqual(out.getvalue().strip(), g.inputs_fingerprint(*self.base))

    def test_a_review_of_older_inputs_is_not_updated_in_place(self):
        old = g.inputs_tag("5", "old")
        comments = [{"id": 1, "user": {"login": "bot"}, "body": g.comment_body("**Looks good**", "h" * 40, "m", tag=old)}]
        self.assertIsNone(g.existing_review_id(comments, "h" * 40, "bot", g.inputs_tag("5", "new")))
        self.assertEqual(g.existing_review_id(comments, "h" * 40, "bot", old), 1)


class DoneFile(unittest.TestCase):
    def test_a_final_status_is_recorded_for_the_workflow(self):
        with tempfile.TemporaryDirectory() as d:
            done = os.path.join(d, "done")
            with mock.patch.dict(os.environ, {"GPT_REVIEW_DONE_FILE": done}), mock.patch.object(g, "run"):
                g.set_status("o/r", "h" * 40, "pending", "x")
                self.assertFalse(os.path.exists(done))
                g.set_status("o/r", "h" * 40, "failure", "x")
            with open(done) as f:
                self.assertEqual(f.read(), "failure")

    def test_a_failed_status_call_records_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            done = os.path.join(d, "done")
            error = subprocess.CalledProcessError(1, "gh")
            with mock.patch.dict(os.environ, {"GPT_REVIEW_DONE_FILE": done}), mock.patch.object(g, "run", side_effect=error):
                with self.assertRaises(subprocess.CalledProcessError):
                    g.set_status("o/r", "h" * 40, "success", "x")
            self.assertFalse(os.path.exists(done))


class Truncation(unittest.TestCase):
    def test_the_comment_warns_when_the_diff_was_cut(self):
        body = g.comment_body("**Looks good**", "a" * 40, "m", diff_chars=g.MAX_DIFF_CHARS + 1)
        self.assertIn("**not reviewed**", body)
        self.assertLess(body.index("not reviewed"), body.index("**Looks good**"))

    def test_no_warning_for_a_whole_diff(self):
        self.assertNotIn("not reviewed", g.comment_body("**Looks good**", "a" * 40, "m", diff_chars=10))


class ExistingReview(unittest.TestCase):
    def comment(self, cid, login, head):
        return {"id": cid, "user": {"login": login}, "body": g.comment_body("**Looks good**", head, "m")}

    def test_finds_our_comment_for_the_same_head(self):
        comments = [self.comment(1, "bot", "a" * 40), self.comment(2, "bot", "b" * 40)]
        self.assertEqual(g.existing_review_id(comments, "b" * 40, "bot"), 2)

    def test_a_head_tag_written_by_the_model_is_ignored(self):
        forged = g.comment_body("**Looks good**\n<!-- head: " + "b" * 40 + " -->", "a" * 40, "m")
        comments = [{"id": 1, "user": {"login": "bot"}, "body": forged}]
        self.assertIsNone(g.existing_review_id(comments, "b" * 40, "bot"))

    def test_ignores_other_heads_and_other_authors(self):
        comments = [self.comment(1, "bot", "a" * 40), self.comment(2, "someone", "b" * 40)]
        self.assertIsNone(g.existing_review_id(comments, "b" * 40, "bot"))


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
        with mock.patch.object(g._opener, "open", return_value=reply("ok")) as urlopen:
            self.assertEqual(g.chat("https://api.example/v1/", "k", "m", [{"role": "user", "content": "hi"}]), "ok")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "https://api.example/v1/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer k")
        self.assertEqual(json.loads(request.data)["model"], "m")
        self.assertEqual(request.get_header("User-agent"), "superday-pr-review/1.0")

    def test_client_errors_are_not_retried(self):
        error = urllib.error.HTTPError("u", 401, "no", {}, None)
        with mock.patch.object(g._opener, "open", side_effect=error) as urlopen:
            with self.assertRaisesRegex(RuntimeError, "HTTP 401"):
                g.chat("https://api.example/v1", "k", "m", [])
        self.assertEqual(urlopen.call_count, 1)

    def test_server_errors_are_retried(self):
        error = urllib.error.HTTPError("u", 502, "bad", {}, None)
        with mock.patch.object(g._opener, "open", side_effect=[error, reply("ok")]), mock.patch("time.sleep"):
            self.assertEqual(g.chat("https://api.example/v1", "k", "m", []), "ok")


class Redirects(unittest.TestCase):
    def test_the_key_is_never_sent_to_a_redirect_target(self):
        import http.server
        import threading

        seen = []

        class Target(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                seen.append(self.headers.get("Authorization"))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"choices":[{"message":{"content":"x"}}]}')

            do_GET = do_POST

            def log_message(self, *args):
                pass

        target = http.server.HTTPServer(("127.0.0.1", 0), Target)

        class Redirector(Target):
            def do_POST(self):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{target.server_port}/v1/chat/completions")
                self.end_headers()

        source = http.server.HTTPServer(("127.0.0.1", 0), Redirector)
        for server in (target, source):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"}):
                with self.assertRaisesRegex(RuntimeError, "HTTP 302"):
                    g.chat(f"http://127.0.0.1:{source.server_port}/v1", "secret", "m", [])
        finally:
            target.shutdown()
            source.shutdown()
        self.assertEqual(seen, [])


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

    def run_posting(self, existing, review="**Looks good**", env_extra=None):
        """Run main() for real posting; return the commands it ran."""
        calls = []

        def fake_run(*args):
            calls.append(args)
            if args[:2] == ("git", "diff"):
                return "+diff"
            if "comments?per_page=100&page=1" in args[-1]:
                return json.dumps(existing)
            return "{}"

        env = {**ENV, "DRY_RUN": "0", "REVIEW_AUTHOR": "bot", **(env_extra or {})}
        with (
            mock.patch.dict(os.environ, env, clear=True),
            mock.patch.object(g, "chat", return_value=review),
            mock.patch.object(g, "run", side_effect=fake_run),
            redirect_stdout(io.StringIO()),
        ):
            self.code = g.main()
        return calls

    @staticmethod
    def statuses(calls):
        return [
            dict(a.split("=", 1) for a in c[4::2])
            for c in calls
            if c[:3] == ("gh", "api", "repos/o/r/statuses/" + "h" * 40)
        ]

    def test_publishes_pending_then_success_on_the_head(self):
        found = self.statuses(self.run_posting([]))
        self.assertEqual([s["state"] for s in found], ["pending", "success"])
        self.assertEqual({s["context"] for s in found}, {"gpt-review"})
        fp = g.inputs_fingerprint("5", "T", "", "b" * 40, "h" * 40)
        self.assertEqual(found[0]["description"], f"GPT review running · PR #5 · inputs {fp}")
        self.assertEqual(found[-1]["description"], f"Looks good · PR #5 · inputs {fp}")

    def test_blocking_issues_publish_failure(self):
        found = self.statuses(self.run_posting([], review="**Blocking issues**\n1. bug"))
        self.assertEqual(self.code, 1)
        self.assertEqual([s["state"] for s in found], ["pending", "failure"])

    def test_a_missing_key_publishes_failure(self):
        found = self.statuses(self.run_posting([], env_extra={"AI_REVIEW_API_KEY": ""}))
        self.assertEqual(self.code, 1)
        self.assertEqual(found[-1]["state"], "failure")
        self.assertTrue(found[-1]["description"].startswith("AI_REVIEW_API_KEY is not set · PR #5 · inputs "))

    def test_a_crash_still_publishes_failure(self):
        with mock.patch.object(g, "build_messages", side_effect=KeyError("boom")):
            found = self.statuses(self.run_posting([]))
        self.assertEqual(self.code, 1)
        self.assertEqual([s["state"] for s in found], ["pending", "failure"])

    def test_publish_status_off_posts_the_comment_without_a_status(self):
        calls = self.run_posting([], env_extra={"PUBLISH_STATUS": "0"})
        self.assertEqual(self.statuses(calls), [])
        self.assertIn(("gh", "api", "repos/o/r/issues/5/comments"), [c[:3] for c in calls])

    def test_dry_run_publishes_nothing(self):
        out = io.StringIO()
        with (
            mock.patch.dict(os.environ, ENV, clear=True),
            mock.patch.object(g, "chat", return_value="**Looks good**"),
            mock.patch.object(g, "run", return_value="+diff") as run,
            redirect_stdout(out),
        ):
            self.assertEqual(g.main(), 0)
        self.assertFalse(any("statuses" in " ".join(c.args) for c in run.call_args_list))

    def test_posts_one_marked_comment(self):
        posts = [c for c in self.run_posting([]) if c[:3] == ("gh", "api", "repos/o/r/issues/5/comments")]
        self.assertEqual(len(posts), 1)
        post = posts[0]
        self.assertEqual(post[:3], ("gh", "api", "repos/o/r/issues/5/comments"))
        with open(post[-1].removeprefix("body=@")) as f:
            self.assertTrue(f.read().startswith("<!-- ai-review -->\n<!-- head: " + "h" * 40))

    def test_a_rerun_updates_the_review_for_the_same_head(self):
        tag = g.inputs_tag("5", g.inputs_fingerprint("5", "T", "", "b" * 40, "h" * 40))
        earlier = {"id": 77, "user": {"login": "bot"}, "body": g.comment_body("**Changes requested**", "h" * 40, "m", tag=tag)}
        calls = self.run_posting([earlier])
        self.assertIn(("gh", "api", "-X", "PATCH", "repos/o/r/issues/comments/77"), [c[:5] for c in calls])
        self.assertFalse(any(c[:3] == ("gh", "api", "repos/o/r/issues/5/comments") for c in calls))


class LinkedIssueText(unittest.TestCase):
    def test_includes_the_issue_title_and_body(self):
        issue = json.dumps({"title": "Add X", "body": "- [ ] criterion"})
        with mock.patch.object(g, "run", return_value=issue) as run:
            text = g.issue_text("o/r", 7)
        run.assert_called_once_with("gh", "api", "repos/o/r/issues/7")
        self.assertEqual(text, "### Linked issue #7: Add X\n- [ ] criterion")

    def test_an_unreadable_issue_is_noted(self):
        error = subprocess.CalledProcessError(1, "gh")
        with mock.patch.object(g, "run", side_effect=error):
            self.assertIn("could not be read", g.issue_text("o/r", 7))

    def test_main_sends_linked_issues_to_the_model(self):
        sent = {}

        def fake_chat(base_url, key, model, messages):
            sent["user"] = messages[1]["content"]
            return "**Looks good**"

        def fake_run(*args):
            if args[:2] == ("gh", "api"):
                return json.dumps({"title": "Add X", "body": "criterion A"})
            return "+diff"

        with (
            mock.patch.dict(os.environ, {**ENV, "PR_BODY": "Closes #7"}, clear=True),
            mock.patch.object(g, "chat", side_effect=fake_chat),
            mock.patch.object(g, "run", side_effect=fake_run),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(g.main(), 0)
        self.assertIn("### Linked issue #7: Add X\ncriterion A", sent["user"])


if __name__ == "__main__":
    unittest.main()
