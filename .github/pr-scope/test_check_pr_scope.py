import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import check_pr_scope as scope


def changes(text):
    """Write records like `git diff --name-status` lines; parse them as `-z` output."""
    return scope.parse_name_status("\0".join(text.replace("\t", "\n").split("\n")) + "\0")


class Problems(unittest.TestCase):
    def test_one_side_passes(self):
        self.assertEqual(scope.problems(changes("M\tbackend/app/main.py\nA\tsupabase/x.sql")), [])

    def test_infra_only_passes(self):
        self.assertEqual(scope.problems(changes("M\tAGENTS.md\nA\t.github/x.py")), [])

    def test_both_sides_fail(self):
        found = scope.problems(changes("M\tfrontend/src/a.ts\nM\tbackend/app/b.py"))
        self.assertEqual(len(found), 1)
        self.assertIn("both frontend/ and backend/", found[0])

    def test_rename_across_sides_fails(self):
        self.assertTrue(scope.problems(changes("R100\tbackend/a.md\tfrontend/a.md")))

    def test_new_migration_passes(self):
        self.assertEqual(scope.problems(changes("A\tsupabase/migrations/2027_new.sql")), [])

    def test_edited_migration_fails(self):
        found = scope.problems(changes("M\tsupabase/migrations/2026_old.sql"))
        self.assertEqual(len(found), 1)
        self.assertIn("2026_old.sql is already on main", found[0])

    def test_type_changed_migration_fails(self):
        self.assertTrue(scope.problems(changes("T\tsupabase/migrations/2026_old.sql")))

    def test_paths_are_raw_not_quoted(self):
        parsed = scope.parse_name_status('A\0frontend/a"b.ts\0R100\0x y\0z\0')
        self.assertEqual(parsed, [("A", 'frontend/a"b.ts', 'frontend/a"b.ts'), ("R", "x y", "z")])

    def test_deleted_or_renamed_migration_fails(self):
        self.assertTrue(scope.problems(changes("D\tsupabase/migrations/2026_old.sql")))
        self.assertTrue(
            scope.problems(changes("R090\tsupabase/migrations/a.sql\tsupabase/migrations/b.sql"))
        )


class AgainstARealRepo(unittest.TestCase):
    def git(self, *args):
        subprocess.run(["git", "-C", self.dir, *args], check=True, capture_output=True)

    def commit(self, path, text):
        file = Path(self.dir, path)
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        self.git("add", path)
        self.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", path)

    def rev(self):
        return subprocess.run(
            ["git", "-C", self.dir, "rev-parse", "HEAD"], check=True, capture_output=True, text=True
        ).stdout.strip()

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.git("init", "-q", "-b", "main")
        self.commit("supabase/migrations/1_init.sql", "create table a ();\n")
        self.base = self.rev()
        self.git("checkout", "-qb", "feature")

    def run_check(self):
        cwd = os.getcwd()
        os.chdir(self.dir)
        try:
            return scope.main(["check", self.base, self.rev()])
        finally:
            os.chdir(cwd)

    def test_new_migration_on_a_branch_passes(self):
        self.commit("supabase/migrations/2_next.sql", "create table b ();\n")
        self.assertEqual(self.run_check(), 0)

    def test_a_quoted_frontend_path_with_backend_fails(self):
        self.commit('frontend/a"b.ts', "export {}\n")
        self.commit("backend/a.py", "x = 1\n")
        self.assertEqual(self.run_check(), 1)

    def test_replacing_the_merged_migration_with_a_symlink_fails(self):
        path = Path(self.dir, "supabase/migrations/1_init.sql")
        path.unlink()
        path.symlink_to("elsewhere.sql")
        self.git("add", "supabase/migrations/1_init.sql")
        self.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "symlink")
        self.assertEqual(self.run_check(), 1)

    def run_script(self):
        # As CI runs it: a real process with a strict UTF-8 stdout.
        script = Path(__file__).with_name("check_pr_scope.py").resolve()
        env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        return subprocess.run(
            [sys.executable, str(script), self.base, self.rev()],
            cwd=self.dir,
            env=env,
            capture_output=True,
        )

    def test_a_frontend_name_that_is_not_utf8_with_backend_fails(self):
        self.commit(os.fsdecode(b"frontend/invalid-\xff.ts"), "export {}\n")
        self.commit("backend/a.py", "x = 1\n")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(b"both frontend/ and backend/", result.stdout)

    def test_editing_a_merged_migration_whose_name_is_not_utf8_fails(self):
        name = os.fsdecode(b"supabase/migrations/3_\xff.sql")
        self.git("checkout", "-q", "main")
        self.commit(name, "create table c ();\n")
        self.base = self.rev()
        self.git("checkout", "-q", "feature")
        self.git("reset", "-q", "--hard", "main")
        self.commit(name, "create table c (id int);\n")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(b"is already on main", result.stdout)

    def test_editing_the_merged_migration_fails(self):
        self.commit("supabase/migrations/1_init.sql", "create table a (id int);\n")
        self.assertEqual(self.run_check(), 1)


if __name__ == "__main__":
    unittest.main()
