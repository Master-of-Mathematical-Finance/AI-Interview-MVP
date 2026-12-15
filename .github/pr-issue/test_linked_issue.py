import os
import unittest
from unittest import mock

import linked_issue

REPO = "Owner/Repo"


def ref(number, state="OPEN", repo=REPO):
    return {"number": number, "state": state, "repository": {"nameWithOwner": repo}}


def check(references, base="main"):
    return linked_issue.problems(references, REPO, base, "main")


class ProblemsTest(unittest.TestCase):
    def test_passes_exactly_one_open_issue_of_this_repo(self):
        self.assertEqual(check([ref(42)]), [])
        self.assertEqual(linked_issue.problems([ref(42, repo="owner/repo")], REPO, "main", "main"), [])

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


class GitHubTest(unittest.TestCase):
    def test_asks_github_for_the_closing_references(self):
        answer = {"data": {"repository": {"pullRequest": {"closingIssuesReferences": {"nodes": [ref(5)]}}}}}
        with mock.patch.object(linked_issue, "_api", return_value=answer) as api:
            self.assertEqual(linked_issue.closing_references("t", REPO, 12), [ref(5)])
        _, method, url, payload = api.call_args.args
        self.assertEqual((method, url), ("POST", "https://api.github.com/graphql"))
        self.assertEqual(payload["variables"], {"owner": "Owner", "name": "Repo", "number": 12})
        self.assertIn("closingIssuesReferences", payload["query"])

    def test_raises_on_a_graphql_error(self):
        with mock.patch.object(linked_issue, "_api", return_value={"errors": [{"message": "x"}]}):
            with self.assertRaises(RuntimeError):
                linked_issue.closing_references("t", REPO, 12)


class MainTest(unittest.TestCase):
    ENV = {"REPO": REPO, "PR_NUMBER": "131", "HEAD_SHA": "abc", "BASE_REF": "main", "DEFAULT_BRANCH": "main", "GITHUB_TOKEN": "t"}

    def run_main(self, references):
        with mock.patch.dict(os.environ, self.ENV), mock.patch.object(
            linked_issue, "closing_references", return_value=references
        ), mock.patch.object(linked_issue, "post_status") as status, mock.patch("builtins.print"):
            code = linked_issue.main()
        return code, status.call_args.args

    def test_posts_success_on_the_head_commit(self):
        code, args = self.run_main([ref(131)])
        self.assertEqual(code, 0)
        self.assertEqual(args, ("t", REPO, "abc", True, "Closes #131 · PR #131"))

    def test_posts_failure_with_the_reason(self):
        code, args = self.run_main([])
        self.assertEqual(code, 1)
        self.assertEqual(args[:4], ("t", REPO, "abc", False))
        self.assertIn("wouldn't close any issue", args[4])

    def test_status_description_fits_githubs_limit(self):
        with mock.patch.object(linked_issue, "_api") as api:
            linked_issue.post_status("t", REPO, "abc", False, "x" * 500)
        self.assertEqual(len(api.call_args.args[3]["description"]), 140)
        self.assertEqual(api.call_args.args[3]["context"], "linked-issue")


if __name__ == "__main__":
    unittest.main()
