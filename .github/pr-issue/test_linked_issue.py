import os
import unittest
from unittest import mock

import linked_issue

REPO = "Owner/Repo"


def issues(*numbers):
    """A fake lookup: the given numbers are issues, 99 is a pull request, others don't exist."""

    def lookup(repo, number):
        if number == 99:
            return {"number": 99, "pull_request": {"url": "…"}}
        return {"number": number} if number in numbers else None

    return lookup


def check(body, base="main", lookup=None):
    return linked_issue.problems(body, REPO, base, "main", lookup or issues(1, 2, 3, 4, 7, 42))


class LinkedIssuesTest(unittest.TestCase):
    def test_finds_each_closing_keyword(self):
        for keyword in ["Closes", "close", "closed", "Fixes", "fix", "fixed", "Resolves", "resolve", "RESOLVED"]:
            with self.subTest(keyword=keyword):
                self.assertEqual(linked_issue.linked_issues(f"{keyword} #42", REPO), [("owner/repo", 42)])

    def test_accepts_a_colon_and_a_full_reference(self):
        self.assertEqual(linked_issue.linked_issues("Closes: #7", REPO), [("owner/repo", 7)])
        self.assertEqual(linked_issue.linked_issues("Fixes owner/repo#7", REPO), [("owner/repo", 7)])

    def test_keeps_the_repository_in_each_reference(self):
        self.assertEqual(
            linked_issue.linked_issues("Closes a/x#7, closes b/y#7", REPO), [("a/x", 7), ("b/y", 7)]
        )

    def test_counts_repeats_of_one_issue_once(self):
        self.assertEqual(linked_issue.linked_issues("Closes #3\nFixes #3\nResolves owner/repo#3", REPO), [("owner/repo", 3)])

    def test_never_joins_text_across_an_html_comment(self):
        self.assertEqual(linked_issue.linked_issues("Clo<!-- note -->ses #12", REPO), [])

    def test_ignores_keywords_in_inline_code(self):
        self.assertEqual(linked_issue.linked_issues("`Closes #12`", REPO), [])
        self.assertEqual(linked_issue.linked_issues("``Closes #12``", REPO), [])

    def test_ignores_keywords_in_fenced_code(self):
        for fence in ["```", "~~~", "```text"]:
            with self.subTest(fence=fence):
                body = f"{fence}\nCloses #12\n{fence[:3]}\nNo issue here"
                self.assertEqual(linked_issue.linked_issues(body, REPO), [])
        self.assertEqual(linked_issue.linked_issues("```\nCloses #12", REPO), [])

    def test_finds_a_directive_next_to_code(self):
        body = "Closes #12\n\n```\nnpm test\n```\nSee `Fixes #13` for syntax."
        self.assertEqual(linked_issue.linked_issues(body, REPO), [("owner/repo", 12)])

    def test_ignores_keywords_inside_html_comments(self):
        self.assertEqual(linked_issue.linked_issues("<!-- Closes #12 -->\nNo issue", REPO), [])

    def test_refuses_mentions_without_a_keyword_and_glued_keywords(self):
        self.assertEqual(linked_issue.linked_issues("Related to #12, see #13. Encloses #14", REPO), [])

    def test_handles_a_missing_body_and_issue_zero(self):
        self.assertEqual(linked_issue.linked_issues(None, REPO), [])
        self.assertEqual(linked_issue.linked_issues("Closes #0", REPO), [])


class ProblemsTest(unittest.TestCase):
    def test_passes_exactly_one_existing_issue(self):
        self.assertEqual(check("Closes #42"), [])
        self.assertEqual(check("Closes #3, and fixes #3 again"), [])

    def test_fails_without_an_issue_or_with_the_empty_template_line(self):
        for body in ["", None, "Closes #\n\n**Side:** infra", "Related to #42"]:
            with self.subTest(body=body):
                self.assertIn("doesn't link an issue", check(body)[0])

    def test_fails_with_two_different_issues(self):
        self.assertIn("links 2 issues", check("Closes #3\nFixes #4")[0])

    def test_fails_for_a_missing_issue(self):
        self.assertIn("doesn't exist", check("Closes #500")[0])

    def test_fails_for_a_pull_request(self):
        self.assertIn("is a pull request", check("Closes #99")[0])

    def test_fails_for_another_repository(self):
        self.assertIn("another repository", check("Closes other/repo#7")[0])

    def test_fails_when_the_pr_does_not_target_the_default_branch(self):
        self.assertIn("Retarget it to `main`", check("Closes #42", base="feature")[0])


class MainTest(unittest.TestCase):
    def env(self, body, base="main"):
        return {"PR_BODY": body, "REPO": REPO, "BASE_REF": base, "DEFAULT_BRANCH": "main", "GITHUB_TOKEN": "t"}

    def test_passes_with_a_linked_issue(self):
        with mock.patch.dict(os.environ, self.env("Closes #131")), mock.patch.object(
            linked_issue, "github_lookup", return_value=issues(131)
        ), mock.patch("builtins.print") as printed:
            self.assertEqual(linked_issue.main(), 0)
        printed.assert_called_with("Linked issue: #131")

    def test_fails_without_one(self):
        with mock.patch.dict(os.environ, self.env("Closes #")), mock.patch.object(
            linked_issue, "github_lookup", return_value=issues()
        ), mock.patch("builtins.print") as printed:
            self.assertEqual(linked_issue.main(), 1)
        self.assertIn("Closes #123", printed.call_args.args[0])

    def test_lookup_treats_404_as_missing(self):
        import urllib.error

        error = urllib.error.HTTPError("u", 404, "Not Found", {}, None)
        with mock.patch("urllib.request.urlopen", side_effect=error):
            self.assertIsNone(linked_issue.github_lookup("t")(REPO, 5))


if __name__ == "__main__":
    unittest.main()
