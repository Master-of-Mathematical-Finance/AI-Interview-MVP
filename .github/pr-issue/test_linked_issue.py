import io
import json
import os
import tempfile
import unittest
from unittest import mock

import linked_issue

REPO = "Owner/Repo"


def ref(number, state="OPEN", repo=REPO):
    return {"number": number, "state": state, "repository": {"nameWithOwner": repo}}


def check(references, base="main", body=None):
    if body is None:
        body = "".join(f"Closes #{r['number']}\n" for r in references)
    return linked_issue.problems(references, REPO, base, "main", body)


class ProblemsTest(unittest.TestCase):
    def test_passes_exactly_one_open_issue_of_this_repo(self):
        self.assertEqual(check([ref(42)]), [])
        self.assertEqual(linked_issue.problems([ref(42, repo="owner/repo")], REPO, "main", "main", "Fixes #42"), [])

    def test_fails_when_merging_closes_no_issue(self):
        # Covers every description GitHub doesn't link: no keyword, keyword in a comment or any
        # kind of code block, the empty template line, or a reference to a pull request.
        self.assertIn("wouldn't close any issue", check([])[0])

    def test_fails_with_two_issues(self):
        self.assertIn("would close 2 issues", check([ref(3), ref(4)])[0])

    def test_fails_for_a_closed_issue(self):
        self.assertIn("already closed", check([ref(7, state="CLOSED")])[0])

    def test_fails_for_another_repository(self):
        self.assertIn("another repository", check([ref(7, repo="other/repo")])[0])

    def test_fails_when_the_pr_does_not_target_the_default_branch(self):
        self.assertIn("Retarget it to `main`", check([ref(42)], base="feature")[0])


    def test_fails_for_an_issue_linked_only_in_the_sidebar(self):
        # GitHub reports a manually linked issue as closing, but the description says nothing.
        self.assertIn("no closing keyword", check([ref(42)], body="Adds the thing.")[0])

    def test_fails_when_the_keyword_names_another_issue(self):
        self.assertIn("names #41", check([ref(42)], body="Closes #41")[0])
        self.assertIn("Name only #42", check([ref(42)], body="Closes #42\nFixes #43")[0])


class KeywordIssuesTest(unittest.TestCase):
    def issues(self, *lines):
        return linked_issue.keyword_issues("\n".join(lines))

    def test_reads_every_closing_keyword(self):
        self.assertEqual(self.issues("Closes #1", "fixes #2", "Resolved: #3", "RESOLVES #4.", "Fix #5"), {1, 2, 3, 4, 5})

    def test_reads_a_reference_inside_a_sentence(self):
        self.assertEqual(self.issues("This fixes #42."), {42})
        self.assertEqual(self.issues("> Quoted: closes #7", "- listed, resolves #8"), {7, 8})

    def test_ignores_plain_mentions(self):
        self.assertEqual(self.issues("Part of #5, see #6"), set())

    def test_ignores_comments_html_and_inline_code(self):
        body = ("<!-- Closes #1 -->", "<pre>", "Closes #2", "</pre>", "", "Use `Closes #3`")
        self.assertEqual(self.issues(*body), set())

    def test_ignores_text_inside_inline_html(self):
        self.assertEqual(self.issues("Example: <code>Closes #42</code>."), set())
        self.assertEqual(self.issues("<kbd>fixes</kbd> #42"), set())
        self.assertEqual(self.issues("Line<br>Closes #9"), {9})  # a void tag hides nothing
        self.assertIn("no closing keyword", check([ref(42)], body="Example: <code>Closes #42</code>.")[0])

    def test_code_between_keyword_and_number_breaks_the_reference(self):
        self.assertEqual(self.issues("Closes `example` #42"), set())
        self.assertEqual(self.issues("Closes <b></b> #42"), set())
        self.assertIn("no closing keyword", check([ref(42)], body="Closes `example` #42")[0])

    def test_ignores_a_code_span_across_lines(self):
        self.assertEqual(self.issues("Example: `", "Closes #42", "` done"), set())

    def test_ignores_fenced_code_by_githubs_rules(self):
        lines = [
            "```",
            "Closes #1",
            "```text",  # text after the fence: still inside the block
            "Closes #2",
            "``",
            "Closes #3",
            "~~~",
            "Closes #4",
            "````",  # same character, longer, nothing after it: closes
            "",
            "Closes #9",
        ]
        self.assertEqual(self.issues(*lines), {9})

    def test_ignores_indented_code_and_fences_in_quotes_and_lists(self):
        self.assertEqual(self.issues("Intro", "", "    Closes #1"), set())
        self.assertEqual(self.issues("> ~~~", "> Closes #2", "> ~~~"), set())
        self.assertEqual(self.issues("- ```", "  Closes #3", "  ```"), set())

    def test_an_unclosed_fence_or_comment_hides_the_rest(self):
        self.assertEqual(self.issues("```", "Closes #1"), set())
        self.assertEqual(self.issues("<!--", "Closes #1"), set())

    def test_handles_an_empty_description_and_windows_line_endings(self):
        self.assertEqual(linked_issue.keyword_issues(None), set())
        self.assertEqual(linked_issue.keyword_issues("Intro\r\n\r\nCloses #4\r\n"), {4})

    def test_a_sidebar_link_with_the_keyword_only_in_code_fails(self):
        for body in (
            "> ```\n> Closes #42\n> ```",
            "`\nCloses #42\n`",
            "Closes ![diagram](diagram.png) #42",
            '<span title="a/>b">Closes #42</span>',
            "<span title='x > y'>Closes #42</span>",
            "Closes &#35;42",
            "Closes &num;42",
            "Closes \\#42",
        ):
            with self.subTest(body=body):
                self.assertIn("no closing keyword", check([ref(42)], body=body)[0])


class FingerprintTest(unittest.TestCase):
    def test_changes_with_the_description_or_base(self):
        one = linked_issue.fingerprint("main", "Closes #1")
        self.assertEqual(one, linked_issue.fingerprint("main", "Closes #1"))
        multiline = "Intro\n\nCloses #1\n"
        self.assertEqual(
            linked_issue.fingerprint("main", multiline),
            linked_issue.fingerprint("main", multiline.replace("\n", "\r\n")),
        )
        self.assertNotEqual(one, linked_issue.fingerprint("main", "Closes #1\nmore"))
        self.assertNotEqual(one, linked_issue.fingerprint("dev", "Closes #1"))
        self.assertRegex(one, r"^[0-9a-f]{12}$")

    def test_cli_hashes_the_pr_json_from_stdin_byte_for_byte(self):
        # A description ending in newlines must hash as the checker saw it.
        body = "Closes #1\n\n"
        pr = json.dumps({"base": {"ref": "main"}, "body": body})
        with mock.patch("sys.stdin", io.StringIO(pr)), mock.patch("builtins.print") as printed:
            self.assertEqual(linked_issue.print_fingerprint(), 0)
        printed.assert_called_once_with(linked_issue.fingerprint("main", body))
        self.assertNotEqual(linked_issue.fingerprint("main", body), linked_issue.fingerprint("main", "Closes #1"))


class GitHubTest(unittest.TestCase):
    def test_asks_github_for_the_live_pull_request(self):
        pr = {"body": "Closes #5", "baseRefName": "main", "closingIssuesReferences": {"nodes": [ref(5)]}}
        answer = {"data": {"repository": {"pullRequest": pr}}}
        with mock.patch.object(linked_issue, "_api", return_value=answer) as api:
            self.assertEqual(linked_issue.pull_request("t", REPO, 12), pr)
        _, method, url, payload = api.call_args.args
        self.assertEqual((method, url), ("POST", "https://api.github.com/graphql"))
        self.assertEqual(payload["variables"], {"owner": "Owner", "name": "Repo", "number": 12})
        for field in ("closingIssuesReferences", "body", "baseRefName", "headRefOid"):
            self.assertIn(field, payload["query"])

    def test_raises_on_a_graphql_error(self):
        with mock.patch.object(linked_issue, "_api", return_value={"errors": [{"message": "x"}]}):
            with self.assertRaises(RuntimeError):
                linked_issue.pull_request("t", REPO, 12)


class MainTest(unittest.TestCase):
    ENV = {"REPO": REPO, "PR_NUMBER": "131", "HEAD_SHA": "abc", "DEFAULT_BRANCH": "main", "GITHUB_TOKEN": "t"}

    def setUp(self):
        handle, self.env_file = tempfile.mkstemp()
        os.close(handle)
        self.addCleanup(os.remove, self.env_file)

    def run_main(self, references=None, body="", base="main", lookup_error=None, head="abc", pr=None):
        if pr is None:
            pr = {
                "body": body,
                "baseRefName": base,
                "headRefOid": head,
                "closingIssuesReferences": {"nodes": references or []},
            }
        lookup = mock.Mock(return_value=pr, side_effect=lookup_error)
        env = {**self.ENV, "GITHUB_ENV": self.env_file}
        with mock.patch.dict(os.environ, env), mock.patch.object(
            linked_issue, "pull_request", lookup
        ), mock.patch.object(linked_issue, "post_status") as status, mock.patch("builtins.print"):
            code = linked_issue.main()
        return code, [c.args for c in status.call_args_list]

    def test_posts_pending_then_success_on_the_head_commit(self):
        code, calls = self.run_main([ref(131)], body="Closes #131")
        self.assertEqual(code, 0)
        self.assertEqual(calls[0][:4], ("t", REPO, "abc", "pending"))
        inputs = linked_issue.fingerprint("main", "Closes #131")
        self.assertEqual(calls[-1], ("t", REPO, "abc", "success", f"Closes #131 · PR #131 · inputs {inputs}"))

    def test_a_push_during_the_check_fails_the_old_head(self):
        # The lookup saw a newer head: its references must not be credited to this commit.
        code, calls = self.run_main([ref(131)], body="Closes #131", head="def4567")
        self.assertEqual(code, 1)
        self.assertEqual(calls[-1][:4], ("t", REPO, "abc", "failure"))
        self.assertIn("Head moved", calls[-1][4])

    def test_a_same_head_edit_after_the_check_changes_the_fingerprint(self):
        # The merge checklist compares the status's fingerprint with the live PR's.
        _, calls = self.run_main([ref(131)], body="Closes #131")
        self.assertIn(linked_issue.fingerprint("main", "Closes #131"), calls[-1][4])
        self.assertNotIn(linked_issue.fingerprint("main", "Closes #131\nedited"), calls[-1][4])

    def test_posts_failure_with_the_reason(self):
        code, calls = self.run_main([])
        self.assertEqual(code, 1)
        self.assertEqual(calls[-1][:4], ("t", REPO, "abc", "failure"))
        self.assertIn("wouldn't close any issue", calls[-1][4])

    def test_a_failed_lookup_replaces_an_earlier_success_with_failure(self):
        # Pending goes up before the lookup, then failure: an old success never survives.
        code, calls = self.run_main(lookup_error=OSError("timed out"))
        self.assertEqual(code, 1)
        self.assertEqual([c[3] for c in calls], ["pending", "failure"])

    def test_an_unexpected_answer_after_the_lookup_still_posts_failure(self):
        code, calls = self.run_main(pr={"body": "Closes #131", "headRefOid": "abc"})  # fields missing
        self.assertEqual(code, 1)
        self.assertEqual([c[3] for c in calls], ["pending", "failure"])

    def test_marks_the_verdict_posted_for_the_workflow_fallback(self):
        self.run_main([ref(131)], body="Closes #131")
        with open(self.env_file, encoding="utf-8") as env_file:
            self.assertIn("LINKED_ISSUE_POSTED=1", env_file.read())

    def test_a_failed_status_write_leaves_the_verdict_unmarked(self):
        # The workflow's fallback step then fails the status instead.
        env = {**self.ENV, "GITHUB_ENV": self.env_file}
        pr = {"body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "closingIssuesReferences": {"nodes": [ref(131)]}}
        with mock.patch.dict(os.environ, env), mock.patch.object(linked_issue, "pull_request", return_value=pr), \
                mock.patch.object(linked_issue, "post_status", side_effect=[None, OSError("down")]), \
                mock.patch("builtins.print"):
            with self.assertRaises(OSError):
                linked_issue.main()
        with open(self.env_file, encoding="utf-8") as env_file:
            self.assertNotIn("LINKED_ISSUE_POSTED", env_file.read())

    def test_a_closed_issue_fails_a_re_run(self):
        # The pre-merge re-check (and any later run) fails once the issue is closed.
        code, calls = self.run_main([ref(131, state="CLOSED")], body="Closes #131")
        self.assertEqual(code, 1)
        self.assertIn("already closed", calls[-1][4])

    def test_judges_the_live_description(self):
        # An edit that leaves the head unchanged is judged on the description the run reads live.
        code, calls = self.run_main([ref(131)], body="No keyword any more")
        self.assertEqual(code, 1)
        self.assertIn("no closing keyword", calls[-1][4])

    def test_uses_the_live_base_branch(self):
        code, calls = self.run_main([ref(131)], body="Closes #131", base="dev")
        self.assertEqual(code, 1)
        self.assertIn("Retarget", calls[-1][4])

    def test_status_description_fits_githubs_limit(self):
        with mock.patch.object(linked_issue, "_api") as api:
            linked_issue.post_status("t", REPO, "abc", "failure", "x" * 500)
        self.assertEqual(len(api.call_args.args[3]["description"]), 140)
        self.assertEqual(api.call_args.args[3]["context"], "linked-issue")


if __name__ == "__main__":
    unittest.main()
