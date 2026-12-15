import os
import unittest
from unittest import mock

import linked_issue


class LinkedIssuesTest(unittest.TestCase):
    def test_finds_each_closing_keyword(self):
        for keyword in ["Closes", "close", "closed", "Fixes", "fix", "fixed", "Resolves", "resolve", "RESOLVED"]:
            with self.subTest(keyword=keyword):
                self.assertEqual(linked_issue.linked_issues(f"{keyword} #42"), [42])

    def test_accepts_a_colon_and_a_cross_repo_reference(self):
        self.assertEqual(linked_issue.linked_issues("Closes: #7"), [7])
        self.assertEqual(linked_issue.linked_issues("Fixes owner/repo#9"), [9])

    def test_lists_several_issues_once_each(self):
        self.assertEqual(linked_issue.linked_issues("Closes #3, closes #4\nFixes #3"), [3, 4])

    def test_refuses_the_empty_template_line(self):
        self.assertEqual(linked_issue.linked_issues("Closes #\n\n**Side:** infra"), [])

    def test_refuses_a_mention_without_a_keyword(self):
        self.assertEqual(linked_issue.linked_issues("Related to #12, see #13"), [])

    def test_refuses_a_keyword_glued_to_another_word(self):
        self.assertEqual(linked_issue.linked_issues("Encloses #12"), [])

    def test_ignores_keywords_inside_html_comments(self):
        self.assertEqual(linked_issue.linked_issues("<!-- Closes #12 -->\nNo issue"), [])

    def test_handles_a_missing_body(self):
        self.assertEqual(linked_issue.linked_issues(None), [])
        self.assertEqual(linked_issue.linked_issues(""), [])

    def test_refuses_issue_zero(self):
        self.assertEqual(linked_issue.linked_issues("Closes #0"), [])


class MainTest(unittest.TestCase):
    def test_passes_with_a_linked_issue(self):
        with mock.patch.dict(os.environ, {"PR_BODY": "Closes #131"}), mock.patch("builtins.print"):
            self.assertEqual(linked_issue.main(), 0)

    def test_fails_without_one(self):
        with mock.patch.dict(os.environ, {"PR_BODY": "Closes #"}), mock.patch("builtins.print") as printed:
            self.assertEqual(linked_issue.main(), 1)
        self.assertIn("Closes #123", printed.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
