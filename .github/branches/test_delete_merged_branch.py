import json
import os
import tempfile
import unittest
from unittest import mock

import delete_merged_branch as d

REPO = "acme/app"
SHA = "a" * 40


def pr(branch="claude/fe-1-x", sha=SHA, merged=True, repo=REPO, base="main", at="2026-12-01T00:00:00Z"):
    return {
        "merged_at": at if merged else None,
        "head": {"ref": branch, "sha": sha, "repo": {"full_name": repo}},
        "base": {"ref": base},
    }


class Decide(unittest.TestCase):
    def call(self, p, ref_sha=SHA, heads=(), bases=()):
        return d.decide(p, ref_sha, set(heads), set(bases), REPO, "main")

    def test_a_merged_branch_at_its_merged_head_is_deleted(self):
        self.assertEqual(self.call(pr()), (True, "merged"))

    def test_an_unmerged_pr_keeps_its_branch(self):
        self.assertEqual(self.call(pr(merged=False)), (False, "not merged"))

    def test_a_fork_branch_is_never_touched(self):
        self.assertFalse(self.call(pr(repo="someone/fork"))[0])

    def test_main_master_and_the_default_branch_are_never_deleted(self):
        for name in ("main", "master"):
            self.assertEqual(self.call(pr(branch=name)), (False, "protected branch"))
        self.assertFalse(d.decide(pr(branch="develop"), SHA, set(), set(), REPO, "develop")[0])

    def test_a_branch_pushed_after_the_merge_is_kept(self):
        self.assertEqual(self.call(pr(), ref_sha="b" * 40), (False, "branch moved after the merge"))

    def test_an_already_deleted_branch_is_reported(self):
        self.assertEqual(self.call(pr(), ref_sha=None), (False, "already deleted"))

    def test_a_branch_still_used_by_an_open_pr_is_kept(self):
        self.assertFalse(self.call(pr(), heads={"claude/fe-1-x"})[0])

    def test_a_branch_that_open_prs_are_based_on_is_kept(self):
        self.assertEqual(self.call(pr(), bases={"claude/fe-1-x"}),
                         (False, "an open PR is based on this branch"))

    def test_the_repository_name_is_compared_case_insensitively(self):
        p = pr(repo="Acme/App")
        self.assertTrue(self.call(p)[0])


class Handle(unittest.TestCase):
    def run_handle(self, prs, open_prs=(), shas=None):
        deleted = []
        shas = shas if shas is not None else {}
        results = d.handle(list(prs), REPO, "main", list(open_prs),
                           sha_of=lambda repo, b: shas.get(b, SHA),
                           delete=lambda repo, b: deleted.append(b))
        return results, deleted

    def test_deletes_only_what_decide_allows(self):
        prs = [pr("claude/a"), pr("claude/b", merged=False), pr("claude/c")]
        open_prs = [pr("claude/d", base="claude/c", merged=False)]
        results, deleted = self.run_handle(prs, open_prs)
        self.assertEqual(deleted, ["claude/a"])
        self.assertIn(("claude/c", False, "an open PR is based on this branch"), results)

    def test_a_reused_branch_name_is_judged_by_its_latest_merged_pr(self):
        old = pr("claude/a", sha="c" * 40, at="2026-11-01T00:00:00Z")
        new = pr("claude/a", sha=SHA, at="2026-12-01T00:00:00Z")
        results, deleted = self.run_handle([old, new])
        self.assertEqual(deleted, ["claude/a"])
        self.assertEqual(len(results), 1)

    def test_fork_branches_are_never_looked_up(self):
        looked = []
        d.handle([pr(repo="x/fork")], REPO, "main", [],
                 sha_of=lambda repo, b: looked.append(b) or SHA, delete=lambda *a: None)
        self.assertEqual(looked, [])


class GhCalls(unittest.TestCase):
    def test_branch_names_are_escaped_in_the_api_path(self):
        self.assertEqual(d.ref_path(REPO, "claude/a b#1"),
                         "repos/acme/app/git/refs/heads/claude/a%20b%231")

    def test_a_missing_branch_reads_as_none(self):
        res = mock.Mock(returncode=1, stdout='{"message":"Not Found"}', stderr="gh: Not Found (HTTP 404)")
        with mock.patch.object(d, "gh", return_value=res):
            self.assertIsNone(d.branch_sha(REPO, "claude/x"))

    def test_any_other_lookup_error_stops_the_run(self):
        res = mock.Mock(returncode=1, stdout="", stderr="HTTP 500")
        with mock.patch.object(d, "gh", return_value=res), self.assertRaises(RuntimeError):
            d.branch_sha(REPO, "claude/x")

    def test_the_lookup_uses_the_exact_ref_endpoint(self):
        res = mock.Mock(returncode=0, stdout=SHA + "\n", stderr="")
        with mock.patch.object(d, "gh", return_value=res) as g:
            self.assertEqual(d.branch_sha(REPO, "claude/x"), SHA)
        self.assertEqual(g.call_args.args[0], "repos/acme/app/git/ref/heads/claude/x")

    def test_pulls_pages_until_a_short_page(self):
        pages = [json.dumps([{}] * 100), json.dumps([{}] * 3)]
        with mock.patch.object(d, "gh", side_effect=[mock.Mock(stdout=p) for p in pages]) as g:
            self.assertEqual(len(d.pulls(REPO, "closed")), 103)
        self.assertIn("page=2", g.call_args.args[0])


class Main(unittest.TestCase):
    def test_event_mode_handles_the_merged_pr_from_the_event(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump({"pull_request": pr("claude/a")}, fh)
        env = {"REPO": REPO, "GITHUB_EVENT_PATH": fh.name}
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(d, "pulls", return_value=[]), \
                mock.patch.object(d, "handle", return_value=[]) as h:
            self.assertEqual(d.main(["event"]), 0)
        self.assertEqual(h.call_args.args[0][0]["head"]["ref"], "claude/a")
        os.unlink(fh.name)

    def test_sweep_mode_considers_only_merged_prs(self):
        closed = [pr("claude/a"), pr("claude/b", merged=False)]
        with mock.patch.dict(os.environ, {"REPO": REPO}), \
                mock.patch.object(d, "pulls", side_effect=[closed, []]), \
                mock.patch.object(d, "handle", return_value=[]) as h:
            self.assertEqual(d.main(["sweep"]), 0)
        self.assertEqual([p["head"]["ref"] for p in h.call_args.args[0]], ["claude/a"])

    def test_dry_run_deletes_nothing(self):
        with mock.patch.dict(os.environ, {"REPO": REPO, "DRY_RUN": "1"}), \
                mock.patch.object(d, "pulls", side_effect=[[pr("claude/a")], []]), \
                mock.patch.object(d, "branch_sha", return_value=SHA), \
                mock.patch.object(d, "gh") as g:
            self.assertEqual(d.main(["sweep"]), 0)
        g.assert_not_called()

    def test_an_unknown_mode_fails(self):
        with mock.patch.dict(os.environ, {"REPO": REPO}):
            self.assertEqual(d.main(["nope"]), 2)


if __name__ == "__main__":
    unittest.main()
