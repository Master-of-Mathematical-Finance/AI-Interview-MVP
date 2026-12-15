import os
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
    def test_reads_every_closing_keyword(self):
        body = "Closes #1. fixes #2, Resolved: #3 and RESOLVES #4"
        self.assertEqual(linked_issue.keyword_issues(body), {1, 2, 3, 4})

    def test_ignores_plain_mentions(self):
        self.assertEqual(linked_issue.keyword_issues("Part of #5, see #6"), set())

    def test_ignores_comments_and_code(self):
        body = "\n".join(
            [
                "<!-- Closes #1 -->",
                "```",
                "Closes #2",
                "````",
                "~~~~",
                "Closes #3",
                "~~~",
                "Closes #4",
                "~~~~~",
                "    Closes #5",
                "Use `Closes #6` like this.",
                "Closes #7",
            ]
        )
        # A closing fence must be the same character and at least as long as the opening one.
        self.assertEqual(linked_issue.keyword_issues(body), {7})

    def test_ignores_code_inside_blockquotes(self):
        body = "> ```\n> Closes #42\n> ```\n>     Fixes #43\n> > `Resolves #44`\n> Closes #7"
        self.assertEqual(linked_issue.keyword_issues(body), {7})

    def test_a_sidebar_link_with_the_keyword_only_in_quoted_code_fails(self):
        body = "> ```\n> Closes #42\n> ```"
        self.assertIn("no closing keyword", check([ref(42)], body=body)[0])

    def test_handles_an_empty_description(self):
        self.assertEqual(linked_issue.keyword_issues(None), set())


class GitHubTest(unittest.TestCase):
    def test_asks_github_for_the_live_pull_request(self):
        pr = {"body": "Closes #5", "baseRefName": "main", "closingIssuesReferences": {"nodes": [ref(5)]}}
        answer = {"data": {"repository": {"pullRequest": pr}}}
        with mock.patch.object(linked_issue, "_api", return_value=answer) as api:
            self.assertEqual(linked_issue.pull_request("t", REPO, 12), pr)
        _, method, url, payload = api.call_args.args
        self.assertEqual((method, url), ("POST", "https://api.github.com/graphql"))
        self.assertEqual(payload["variables"], {"owner": "Owner", "name": "Repo", "number": 12})
        for field in ("closingIssuesReferences", "body", "baseRefName"):
            self.assertIn(field, payload["query"])

    def test_raises_on_a_graphql_error(self):
        with mock.patch.object(linked_issue, "_api", return_value={"errors": [{"message": "x"}]}):
            with self.assertRaises(RuntimeError):
                linked_issue.pull_request("t", REPO, 12)


class MainTest(unittest.TestCase):
    ENV = {"REPO": REPO, "PR_NUMBER": "131", "HEAD_SHA": "abc", "DEFAULT_BRANCH": "main", "GITHUB_TOKEN": "t"}

    def run_main(self, references=None, body="", base="main", lookup_error=None):
        pr = {"body": body, "baseRefName": base, "closingIssuesReferences": {"nodes": references or []}}
        lookup = mock.Mock(return_value=pr, side_effect=lookup_error)
        with mock.patch.dict(os.environ, self.ENV), mock.patch.object(
            linked_issue, "pull_request", lookup
        ), mock.patch.object(linked_issue, "post_status") as status, mock.patch("builtins.print"):
            code = linked_issue.main()
        return code, [c.args for c in status.call_args_list]

    def test_posts_pending_then_success_on_the_head_commit(self):
        code, calls = self.run_main([ref(131)], body="Closes #131")
        self.assertEqual(code, 0)
        self.assertEqual(calls[0][:4], ("t", REPO, "abc", "pending"))
        self.assertEqual(calls[-1], ("t", REPO, "abc", "success", "Closes #131 · PR #131"))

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
