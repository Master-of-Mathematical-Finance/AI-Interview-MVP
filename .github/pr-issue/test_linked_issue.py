import io
import json
import os
import subprocess
import textwrap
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

    def test_sidebar_link_with_escaped_backtick_or_multiblock_code(self):
        for body in (r"\`literal `Closes #42`", "<code>\n\nCloses #42\n\n</code>"):
            self.assertTrue(check([ref(42)], body=body), body)

    def test_html_attributes_do_not_change_scope(self):
        for html in ('<div title="<code>">Note</div>', '<div title="</code>">Note</div>', '<!-- <code> -->'):
            self.assertEqual(check([ref(42)], body=html + "\n\nCloses #42"), [])
        self.assertTrue(check([ref(42)], body='<code>\n\n<div title="</code>">Note</div>\n\nCloses #42\n\n</code>'))

    def test_qualified_local_references(self):
        for body in ("Fixes Owner/Repo#42", "Resolves https://github.com/Owner/Repo/issues/42"):
            self.assertEqual(check([ref(42)], body=body), [])
        self.assertTrue(check([ref(42)], body="Fixes other/repo#42"))

    def test_ignores_external_examples(self):
        for sample in ("<!-- Fixes Other/Repo#99 -->", "`Fixes Other/Repo#99`", "```\nFixes Other/Repo#99\n```"):
            self.assertEqual(check([ref(42)], body="Closes #42\n\n" + sample), [])

    def test_rejects_external_references_invisible_to_workflow(self):
        for extra in ("Fixes Other/Private#99", "Resolves https://github.com/Other/Private/issues/99"):
            self.assertIn("external", check([ref(42)], body="Closes #42\n\n" + extra)[0])

    def test_same_head_metadata_edit_prevents_payload(self):
        pr = {"head": {"sha": "a"*40}, "base": {"ref": "main"}, "title": "T", "body": "Closes #42"}
        fp = linked_issue.fingerprint("main", pr["body"], "T")
        pr["base"]["repo"] = {"full_name": REPO}
        payload = linked_issue.checked_payload(pr, 12, "a"*40, fp, 42)
        self.assertEqual(payload["sha"], "a"*40)
        self.assertEqual(payload["commit_message"], linked_issue.recorded_message(12, "a"*40, 42))
        with self.assertRaises(ValueError):
            linked_issue.checked_payload(pr, 12, "a"*40, fp, 43)
        with self.assertRaises(ValueError):
            linked_issue.checked_payload({**pr, "body": "Closes #43"}, 12, "a"*40, fp)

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
        # GitHub reports no second issue when 43 is a PR or unused.
        self.assertEqual(check([ref(42)], body="Closes #42\n\nFixes #43"), [])


class KeywordIssuesTest(unittest.TestCase):
    def issues(self, *lines):
        return linked_issue.keyword_issues("\n".join(lines))

    def test_reads_a_closing_line_of_its_own(self):
        self.assertEqual(self.issues("Closes #1", "", "fixes #2", "", "Resolved: #3", "", "  RESOLVES #4  ", "", "Fix #5"), {1, 2, 3, 4, 5})
        self.assertEqual(self.issues("Intro.", "", "Closes #42", "", "More."), {42})

    def test_accepts_visible_prose(self):
        for body in ("This fixes #42.", "Closes #42.", "Intro\nCloses #42",
                     "- Closes #42", "This **fixes #42**."):
            self.assertEqual(check([ref(42)], body=body), [], body)

    def test_adjacent_html(self):
        for body in ("Closes #42 <!-- tracking note -->", "This <b>change</b> fixes #42."):
            self.assertEqual(check([ref(42)], body=body), [], body)
        for body in ("Note <!-- fixes #42 -->", "Intro <span hidden>Closes #42</span>"):
            self.assertEqual(self.issues(body), set(), body)

    def test_ignores_non_references(self):
        for body in ("prefixes #42", "Fixes #42abc", "~~Fixes #42~~",
                     "[Fixes #42](url)", "Fixes #42.0", "Fixes #42_extra"):
            self.assertEqual(self.issues(body), set(), body)

    def test_merge_payload(self):
        payload = linked_issue.merge_payload(132, "a"*40)
        self.assertEqual(payload, {"commit_title": "Merge pull request #132",
                          "commit_message": "Reviewed and tested.", "sha": "a"*40, "merge_method": "merge"})
        with self.assertRaises(ValueError):
            linked_issue.merge_payload(132, "a"*40, message="Fixes #99")

    def test_ignores_plain_mentions(self):
        self.assertEqual(self.issues("Part of #5, see #6"), set())

    def test_ignores_code_comments_and_html(self):
        for lines in (
            ("<!-- Closes #1 -->",),
            ("<pre>", "Closes #2", "</pre>"),
            ("`Closes #3`",),
            ("```", "Closes #4", "```"),
            ("~~~", "Closes #4", "~~~"),
            ("Intro", "", "    Closes #5"),
            ("```", "Closes #6"),  # an unclosed fence hides the rest
            ("<!--", "Closes #7"),
            ("<code>Closes #8</code>",),
            ("<kbd>Closes</kbd> #9",),
        ):
            with self.subTest(lines=lines):
                self.assertEqual(self.issues(*lines), set())

    def test_nothing_rendered_can_stand_in_for_the_line(self):
        for body in (
            "Closes `example` #42",
            "`\nCloses #42\n`",
            "Closes ![diagram](diagram.png) #42",
            "Closes [#42](https://example.com)",
            "[Closes](https://example.com) #42",
            "**Closes** #42",
            "Closes <b></b> #42",
            '<span title="a/>b">Closes #42</span>',
            "Closes &#35;42",
            "Closes &num;42",
            "Closes \\#42",
        ):
            with self.subTest(body=body):
                self.assertEqual(linked_issue.keyword_issues(body), set())
                # With #42 linked only in the sidebar, the check fails.
                self.assertIn("no closing keyword", check([ref(42)], body=body)[0])

    def test_handles_an_empty_description_and_windows_line_endings(self):
        self.assertEqual(linked_issue.keyword_issues(None), set())
        self.assertEqual(linked_issue.keyword_issues("Intro\r\n\r\nCloses #4\r\n"), {4})


class WorkflowTest(unittest.TestCase):
    """The workflow posts pending once before the checker runs, and failure if no verdict was posted."""

    def setUp(self):
        path = os.path.join(os.path.dirname(__file__), "..", "workflows", "pr-linked-issue.yml")
        with open(path, encoding="utf-8") as workflow:
            self.text = workflow.read()

    def test_posts_pending_before_the_check_and_a_fallback_after(self):
        pending = self.text.index("state=pending")
        check = self.text.index("python .github/pr-issue/linked_issue.py")
        fallback = self.text.index("LINKED_ISSUE_POSTED != '1'")
        self.assertLess(pending, check)
        self.assertLess(check, fallback)
        self.assertEqual(self.text.count("state=pending"), 1)
        self.assertIn("if: failure() && env.HEAD_SHA != '' && env.LINKED_ISSUE_POSTED != '1'", self.text)


    def test_dispatch_resolves_live_head_and_names_run(self):
        step = self.text.split("        run: |\n")[1].split("\n      - ")[0]
        with tempfile.NamedTemporaryFile() as env_file:
            env = dict(REPO=REPO, PR_NUMBER="132", EVENT_HEAD_SHA="", GITHUB_ENV=env_file.name)
            stub = 'gh() { if [[ "$2" == repos/Owner/Repo/pulls/132 ]]; then echo live; else echo "$@"; fi; }\n'
            out = subprocess.check_output(["bash", "-ec", stub + textwrap.dedent(step)], env=env, text=True)
            self.assertIn("/statuses/live -f state=pending", out)
        self.assertIn("inputs.nonce", self.text)
        runs = [{"display_title": "Linked issue · PR #132 · abc1"}, {"display_title": "Linked issue · PR #132 · abc"}]
        self.assertEqual(linked_issue.dispatch_run(runs, 132, "abc"), runs[1])

    def test_failed_dispatch_cannot_reuse_an_earlier_success(self):
        runs = [{"display_title": "Linked issue · PR #132 · old", "status": "completed", "conclusion": "success"},
                {"display_title": "Linked issue · PR #132 · new", "status": "completed", "conclusion": "failure"}]
        with self.assertRaises(RuntimeError):
            linked_issue.dispatch_run(runs, 132, "new")

    def test_setup_failure_posts_both_statuses_on_event_head(self):
        steps = self.text.split("        run: |\n")
        with tempfile.TemporaryDirectory() as folder:
            env_file = os.path.join(folder, "env")
            env = dict(REPO=REPO, PR_NUMBER="132", EVENT_HEAD_SHA="abcd", GITHUB_ENV=env_file)
            for step, state in ((steps[1], "pending"), (steps[-1], "failure")):
                script = textwrap.dedent(step.split("\n      - ")[0])
                output = subprocess.check_output(
                    ["bash", "-ec", 'gh() { echo "$@"; }\n' + script], env=env, text=True
                )
                self.assertIn(f"api -X POST repos/{REPO}/statuses/abcd -f state={state} -f context=linked-issue-132 ", output)
                with open(env_file) as saved:
                    env.update(line.strip().split("=", 1) for line in saved)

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
        self.assertNotEqual(one, linked_issue.fingerprint("main", "Closes #1", "Fixes #9"))
        self.assertRegex(one, r"^[0-9a-f]{12}$")

    def test_cli_hashes_the_pr_json_from_stdin_byte_for_byte(self):
        # A description ending in newlines must hash as the checker saw it.
        body = "Closes #1\n\n"
        pr = json.dumps({"base": {"ref": "main"}, "body": body})
        with mock.patch("sys.stdin", io.StringIO(pr)), mock.patch("builtins.print") as printed:
            self.assertEqual(linked_issue.print_fingerprint(), 0)
        printed.assert_called_once_with(linked_issue.fingerprint("main", body, ""))
        self.assertNotEqual(linked_issue.fingerprint("main", body), linked_issue.fingerprint("main", "Closes #1"))


class GitHubTest(unittest.TestCase):
    def test_asks_github_for_the_live_pull_request(self):
        pr = {"commits": {"pageInfo": {"hasNextPage": False}, "nodes": []}, "body": "Closes #5", "baseRefName": "main", "closingIssuesReferences": {"nodes": [ref(5)]}}
        answer = {"data": {"repository": {"defaultBranchRef": {"name": "main"}, "pullRequest": pr}}}
        with mock.patch.object(linked_issue, "_api", return_value=answer) as api:
            self.assertEqual(linked_issue.pull_request("t", REPO, 12), pr)
        _, method, url, payload = api.call_args.args
        self.assertEqual((method, url), ("POST", "https://api.github.com/graphql"))
        self.assertEqual(payload["variables"], {"owner": "Owner", "name": "Repo", "number": 12})
        for field in ("closingIssuesReferences", "body", "baseRefName", "headRefOid", "title", "commits"):
            self.assertIn(field, payload["query"])

    def test_paginates_commits_and_checks_later_messages(self):
        def page(messages, more):
            pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
                  "closingIssuesReferences": {"nodes": [ref(131)]},
                  "commits": {"totalCount": 101, "pageInfo": {"hasNextPage": more, "endCursor": "cursor"},
                              "nodes": [{"commit": {"message": m}} for m in messages]}}
            return {"data": {"repository": {"defaultBranchRef": {"name": "main"}, "pullRequest": pr}}}

        for message, expected in (("Work", "success"), ("Closes #99", "failure")):
            with mock.patch.object(linked_issue, "is_issue", return_value=True), mock.patch.object(linked_issue, "_api", side_effect=[page(["Work"]*100, True), page([message], False), page(["Work"]*100, True), page([message], False)]) as api:
                state, detail = linked_issue.judge("token", REPO, 132, "abc", "main")
                self.assertEqual(state, expected, detail)
                self.assertEqual(api.call_args.args[-1]["variables"]["after"], "cursor")
                if state == "failure":
                    self.assertIn("#99", detail)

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

    def run_main(
        self, references=None, body="", base="main", lookup_error=None, head="abc", pr=None, title="T", messages=("Work",)
    ):
        if pr is None:
            pr = {
                "title": title,
                "body": body,
                "baseRefName": base,
                "headRefOid": head,
                "closingIssuesReferences": {"nodes": references or []},
                "commits": {"totalCount": len(messages), "nodes": [{"commit": {"message": m}} for m in messages]},
            }
        lookup = mock.Mock(return_value=pr, side_effect=lookup_error)
        env = {**self.ENV, "GITHUB_ENV": self.env_file}
        with mock.patch.dict(os.environ, env), mock.patch.object(
            linked_issue, "pull_request", lookup
        ), mock.patch.object(linked_issue, "post_status") as status, mock.patch("builtins.print"):
            code = linked_issue.main()
        return code, [c.args for c in status.call_args_list]

    def test_posts_only_the_verdict_on_the_head_commit(self):
        code, calls = self.run_main([ref(131)], body="Closes #131")
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)  # the workflow posted pending already
        inputs = linked_issue.fingerprint("main", "Closes #131", "T")
        self.assertEqual(calls[-1], ("t", REPO, "abc", "success", f"Closes #131 · PR #131 · inputs {inputs}"))

    def test_fixed_payload_excludes_pr_title(self):
        code, _ = self.run_main([ref(131)], body="Closes #131", title="Fixes #9", messages=("Work",))
        self.assertEqual(code, 0)
        self.assertNotIn("Fixes #9", json.dumps(linked_issue.merge_payload(131, "a"*40)))

    def test_live_default_wins_over_event(self):
        pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "liveDefault": "new-main", "closingIssuesReferences": {"nodes": [ref(131)]},
              "commits": {"totalCount": 0, "nodes": []}}
        code, calls = self.run_main(pr=pr)
        self.assertEqual(code, 1)
        self.assertIn("new-main", calls[-1][4])

    def test_inaccessible_external_reference_fails_closed(self):
        from urllib.error import HTTPError
        with mock.patch.object(linked_issue, "_api", side_effect=HTTPError("url", 404, "missing", {}, None)):
            code, _ = self.run_main([ref(131)], body="Closes #131", messages=("Fixes other/repo#132",))
            self.assertEqual(code, 1)

    def test_ignores_incomplete_numbers(self):
        for message in ("Fixes #132abc", "Fixes Owner/Repo#132abc", "Fixes https://github.com/Owner/Repo/issues/132abc"):
            with mock.patch.object(linked_issue, "is_issue", return_value=True) as lookup:
                code, _ = self.run_main([ref(131)], body="Closes #131", messages=(message,))
                self.assertEqual(code, 0)
                lookup.assert_not_called()

    def test_refreshes_after_commit_lookup(self):
        pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "closingIssuesReferences": {"nodes": [ref(131)]},
              "commits": {"totalCount": 1, "nodes": [{"commit": {"message": "Fixes #132"}}]}}
        changed = {**pr, "closingIssuesReferences": {"nodes": [ref(131), ref(133)]}}
        with mock.patch.object(linked_issue, "pull_request", side_effect=[pr, changed]), \
             mock.patch.object(linked_issue, "is_issue", return_value=False):
            self.assertEqual(linked_issue.judge("t", REPO, 131, "abc", "main")[0], "failure")

    def test_commit_target_types(self):
        from urllib.error import HTTPError
        for result, expected in (({"pull_request": {}, "state":"open"}, 0), ({"state":"closed"}, 1),
                                 (HTTPError("url", 404, "missing", {}, None), 0), ({"state":"open"}, 1)):
            with mock.patch.object(linked_issue, "_api", side_effect=[result]):
                code, _ = self.run_main([ref(131)], body="Closes #131", messages=("Fixes #132",))
                self.assertEqual(code, expected, result)

    @mock.patch("linked_issue.is_issue", return_value=True)
    def test_fails_when_a_commit_message_closes_another_issue(self, lookup):
        for title, messages in (
            ("T", ("Work", "Fixes #132")),
            ("T", ("closes other/repo#5",)),
            ("T", ("Resolves https://github.com/Owner/Repo/issues/7",)),
        ):
            with self.subTest(title=title, messages=messages):
                code, calls = self.run_main([ref(131)], body="Closes #131", title=title, messages=messages)
                self.assertEqual(code, 1)
                self.assertIn("would also close", calls[-1][4])

    def test_commit_messages_may_name_the_linked_issue_or_mention_others(self):
        code, _ = self.run_main([ref(131)], body="Closes #131", messages=("Closes #131", "Part of #5, see #6"))
        self.assertEqual(code, 0)

    def test_fails_on_an_incomplete_response(self):
        pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "closingIssuesReferences": {"nodes": [ref(131)]},
              "commits": {"totalCount": 101, "nodes": [{"commit": {"message": "Work"}}] * 100}}
        code, calls = self.run_main(pr=pr)
        self.assertEqual(code, 1)
        self.assertIn("incomplete", calls[-1][4])

    def test_push_between_reads(self):
        pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "closingIssuesReferences": {"nodes": [ref(131)]},
              "commits": {"totalCount": 1, "nodes": [{"commit": {"message": "Work"}}]}}
        with mock.patch.object(linked_issue, "pull_request", side_effect=[pr, dict(pr, headRefOid="def")]):
            self.assertEqual(linked_issue.judge("t", REPO, 131, "abc", "main")[0], "failure")

    def test_wrong_run(self):
        status = {"state":"success", "description":"Closes #131 · PR #132 · inputs abc", "target_url":"url/1"}
        with self.assertRaises(ValueError):
            linked_issue.verify_run(status, "url/2", 132, 131, "abc")
        linked_issue.verify_run(status, "url/1", 132, 131, "abc")

    def test_a_push_during_the_check_fails_the_old_head(self):
        # The lookup saw a newer head: its references must not be credited to this commit.
        code, calls = self.run_main([ref(131)], body="Closes #131", head="def4567")
        self.assertEqual(code, 1)
        self.assertEqual(calls[-1][:4], ("t", REPO, "abc", "failure"))
        self.assertIn("Head moved", calls[-1][4])

    def test_a_same_head_edit_after_the_check_changes_the_fingerprint(self):
        # The merge checklist compares the status's fingerprint with the live PR's.
        _, calls = self.run_main([ref(131)], body="Closes #131")
        self.assertIn(linked_issue.fingerprint("main", "Closes #131", "T"), calls[-1][4])
        self.assertNotIn(linked_issue.fingerprint("main", "Closes #131\nedited", "T"), calls[-1][4])

    def test_posts_failure_with_the_reason(self):
        code, calls = self.run_main([])
        self.assertEqual(code, 1)
        self.assertEqual(calls[-1][:4], ("t", REPO, "abc", "failure"))
        self.assertIn("wouldn't close any issue", calls[-1][4])

    def test_a_failed_lookup_replaces_an_earlier_success_with_failure(self):
        # The workflow's pending went up before the lookup; then failure: an old success never survives.
        code, calls = self.run_main(lookup_error=OSError("timed out"))
        self.assertEqual(code, 1)
        self.assertEqual([c[3] for c in calls], ["failure"])

    def test_an_unexpected_answer_after_the_lookup_still_posts_failure(self):
        code, calls = self.run_main(pr={"body": "Closes #131", "headRefOid": "abc"})  # fields missing
        self.assertEqual(code, 1)
        self.assertEqual([c[3] for c in calls], ["failure"])

    def test_marks_the_verdict_posted_for_the_workflow_fallback(self):
        self.run_main([ref(131)], body="Closes #131")
        with open(self.env_file, encoding="utf-8") as env_file:
            self.assertIn("LINKED_ISSUE_POSTED=1", env_file.read())

    def test_a_failed_status_write_leaves_the_verdict_unmarked(self):
        # The workflow's fallback step then fails the status instead.
        env = {**self.ENV, "GITHUB_ENV": self.env_file}
        pr = {"title": "T", "body": "Closes #131", "baseRefName": "main", "headRefOid": "abc",
              "closingIssuesReferences": {"nodes": [ref(131)]},
              "commits": {"totalCount": 1, "nodes": [{"commit": {"message": "Work"}}]}}
        with mock.patch.dict(os.environ, env), mock.patch.object(linked_issue, "pull_request", return_value=pr), \
                mock.patch.object(linked_issue, "post_status", side_effect=OSError("down")), \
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

    def test_shared_commit_independent_verdicts(self):
        with mock.patch.object(linked_issue, "_api") as api:
            for number, state in (("132", "success"), ("133", "failure")):
                with mock.patch.dict(os.environ, PR_NUMBER=number):
                    linked_issue.post_status("t", REPO, "abc", state, "test")
            self.assertEqual({c.args[3]["context"]: c.args[3]["state"] for c in api.call_args_list},
                             {"linked-issue-132": "success", "linked-issue-133": "failure"})

    @mock.patch.dict(os.environ, PR_NUMBER="132")
    def test_status_description_fits_githubs_limit(self):
        with mock.patch.object(linked_issue, "_api") as api:
            linked_issue.post_status("t", REPO, "abc", "failure", "x" * 500)
        self.assertEqual(len(api.call_args.args[3]["description"]), 140)
        self.assertEqual(api.call_args.args[3]["context"], "linked-issue-132")


class AuditTest(unittest.TestCase):
    def test_pagination_and_closure_filters(self):
        from audit_merge import candidates

        def closure(actor, stamp):
            return {"event": "closed", "actor": {"login": actor}, "created_at": f"2026-01-01T00:{stamp}Z"}

        pr = {"merged_at": "2026-01-01T00:01:00Z", "merged_by": {"login": "owner"}}
        responses = [
            [[{"number": 1}], [{"number": 2}]],
            [[closure("other", "01:01"), closure("owner", "00:59"), closure("owner", "03:00")]],
            [[], [closure("owner", "02:59")]],
        ]
        with mock.patch("audit_merge.subprocess.check_output", side_effect=list(map(json.dumps, responses))) as api:
            self.assertEqual(list(candidates(REPO, pr)), [2])
            for call in api.call_args_list:
                self.assertIn("--paginate", call.args[0])

    def test_commit_evidence_with_missing_or_different_actor(self):
        from audit_merge import candidates

        pr = {"merged_at": "2026-01-01T00:01:00Z", "merged_by": {"login": "owner"}}
        events = [{"event": "closed", "created_at": pr["merged_at"], "commit_id": sha, "actor": actor}
                  for sha, actor in (("merge", None), ("head", {"login": "other"}))]
        with mock.patch("audit_merge.pages", side_effect=[[{"number": 1}, {"number": 2}], events[:1], events[1:]]):
            self.assertEqual(list(candidates(REPO, pr, {"merge", "head"})), [1, 2])

    @mock.patch("audit_merge.pages", return_value=[])
    def test_closure_cli(self, events):
        import audit_merge

        pr = {"merged_at": "2026-01-01T00:00:00Z", "merge_commit_sha": "merge", "body": "Edited after merge",
              "head": {"sha": "a"*40}}
        message = linked_issue.recorded_message(132, "a"*40, 131)
        commit = {"message": "Merge pull request #132\n\n" + message, "parents": [{"sha":"base"}, {"sha":"a"*40}]}
        with mock.patch("audit_merge.api", side_effect=[pr, commit, {"state": "open"}, {}, {"state": "closed"}]) as api:
            audit_merge.main([REPO, "132", "--ensure-closed", "131"])
            self.assertEqual(api.call_args_list[3].args, ("repos/Owner/Repo/issues/131", "-X", "PATCH", "-f", "state=closed", "-f", "state_reason=completed"))
            self.assertEqual(api.call_args_list[4].args, ("repos/Owner/Repo/issues/131",))
        with mock.patch("audit_merge.api", side_effect=[pr, commit]) as api:
            with self.assertRaises(SystemExit):
                audit_merge.main([REPO, "132", "--ensure-closed", "999"])
            self.assertEqual(api.call_count, 2)

    def test_comparison_pages(self):
        import audit_merge

        pr = {"merged_at": "2026-01-01T00:00:00Z", "merge_commit_sha": "merge"}
        commit = {"parents": [{"sha": "base"}]}
        results = [{"total_commits": 2, "commits": [{"sha": "head"}]}, {"commits": [{"sha": "merge"}]}]
        for complete in (True, False):
            with mock.patch("audit_merge.api", side_effect=[pr, commit]), mock.patch(
                "audit_merge.subprocess.check_output", return_value=json.dumps(results if complete else results[:1])
            ) as command, mock.patch("audit_merge.poll", side_effect=lambda fetch: fetch()), mock.patch(
                "audit_merge.candidates", return_value=[131]
            ) as candidates:
                if complete:
                    audit_merge.main([REPO, "132"])
                    candidates.assert_called_once_with(REPO, pr, {"head", "merge"})
                    self.assertIn("--paginate", command.call_args.args[0])
                else:
                    with self.assertRaises(SystemExit):
                        audit_merge.main([REPO, "132"])

    def test_reopened_issue_is_not_closed_again(self):
        import audit_merge
        with mock.patch("audit_merge.api", return_value={"state":"open"}) as api, mock.patch(
            "audit_merge.pages", return_value=[{"event":"reopened","created_at":"2026-01-01T01:00:00Z"}]
        ):
            with self.assertRaises(RuntimeError):
                audit_merge.ensure_closed(REPO, 131, "2026-01-01T00:00:00Z")
            api.assert_called_once()

    def test_concurrent_reopen_during_patch(self):
        import audit_merge
        event = {"event": "reopened", "created_at": "2026-01-01T00:00:03Z"}
        with mock.patch("audit_merge.api", side_effect=[{"state":"open"}, {}, {"state":"closed"}]), mock.patch(
            "audit_merge.pages", side_effect=[[], [event]]
        ):
            with self.assertRaisesRegex(RuntimeError, "concurrent reopen"):
                audit_merge.ensure_closed(REPO, 131, "2026-01-01T00:00:00Z")

    def test_ensure_closed(self):
        from audit_merge import ensure_closed

        closed = {"state": "closed"}
        with mock.patch("audit_merge.api", return_value=closed) as api:
            ensure_closed(REPO, 131)
            api.assert_called_once_with("repos/Owner/Repo/issues/131")
        with mock.patch("audit_merge.api", side_effect=[{"state": "open"}, closed, closed]) as api:
            ensure_closed(REPO, 131)
            self.assertIn("state_reason=completed", api.call_args_list[1].args)
        with mock.patch("audit_merge.api", side_effect=[{"state": "open"}, RuntimeError("failed")]):
            with self.assertRaises(RuntimeError):
                ensure_closed(REPO, 131)

    def test_same_second_closure(self):
        from audit_merge import candidates

        pr = {"merged_at": "2026-01-01T00:01:00Z", "merged_by": {"login": "owner"}}
        event = {"event": "closed", "created_at": pr["merged_at"], "actor": pr["merged_by"]}
        with mock.patch("audit_merge.pages", side_effect=[[{"number": 1}], [event]]) as fetch:
            self.assertEqual(list(candidates(REPO, pr)), [1])
            self.assertIn("00%3A00%3A59Z", fetch.call_args_list[0].args[0])

    def test_includes_late_and_reopened_candidates(self):
        from audit_merge import poll

        fetch = mock.Mock(side_effect=[{131}, {131, 133}, {131}])
        wait = mock.Mock()
        self.assertEqual(poll(fetch, wait, intervals=2), {131, 133})
        self.assertEqual(wait.call_count, 2)


if __name__ == "__main__":
    unittest.main()
