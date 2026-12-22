"""Checks that AGENTS.md is the single agent-rules file and stays accurate."""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
AGENTS = (ROOT / "AGENTS.md").read_text(encoding="utf-8")


class ClaudeMdImportsAgentsMd(unittest.TestCase):
    def test_claude_md_is_only_the_import(self):
        text = (ROOT / "CLAUDE.md").read_text(encoding="utf-8")
        self.assertEqual(text.strip(), "@AGENTS.md")


class AgentsMdContent(unittest.TestCase):
    def test_has_the_four_working_principles(self):
        for heading in (
            "1. **Think before coding.**",
            "2. **Simplicity first.**",
            "3. **Surgical changes.**",
            "4. **Goal-driven execution.**",
        ):
            self.assertIn(heading, AGENTS)

    def test_keeps_the_points_easy_to_skip(self):
        # From the source: state assumptions, push back, stop when confused, plan with checks.
        for phrase in ("assumptions", "push back", "stop and say what is unclear", "plan"):
            self.assertIn(phrase, AGENTS)

    def test_readme_links_resolve(self):
        for readme in (ROOT / "README.md", ROOT / "frontend" / "README.md"):
            with self.subTest(readme=readme.relative_to(ROOT)):
                links = re.findall(r"\]\(([^)#\s]+)\)", readme.read_text(encoding="utf-8"))
                local = [link for link in links if "://" not in link and not link.startswith("mailto:")]
                self.assertTrue(local)
                missing = [link for link in local if not (readme.parent / link).exists()]
                self.assertEqual(sorted(missing), [])

    def test_has_review_guidelines_for_codex(self):
        # Codex code review reads this exact heading in AGENTS.md.
        section = AGENTS.split("## Review guidelines", 1)
        self.assertEqual(len(section), 2)
        body = section[1].split("\n## ", 1)[0]
        for phrase in ("CurrentUserDep", "user_id", "row level security", "P1"):
            self.assertIn(phrase, body)

    def test_coderabbit_is_gone(self):
        # Replaced by the Codex review (owner's decision, 2026-12-21).
        self.assertFalse((ROOT / ".coderabbit.yaml").exists())
        for doc in (
            "AGENTS.md",
            "README.md",
            "docs/architecture.md",
            ".claude/skills/superday-workflow/SKILL.md",
            ".github/workflows/ci.yml",
        ):
            text = (ROOT / doc).read_text(encoding="utf-8")
            for word in ("CodeRabbit", "coderabbit"):
                self.assertNotIn(word, text, f"{doc} still mentions {word}")

    def test_merge_checklist_checks_the_codex_review_of_this_comparison(self):
        skill = (ROOT / ".claude/skills/superday-workflow/SKILL.md").read_text(encoding="utf-8")
        # The codex-review status on the head, bound to the PR's current inputs.
        self.assertIn('select(.context=="codex-review")', skill)
        self.assertIn("python3 .github/review/codex_review.py fingerprint", skill)
        self.assertIn("every Critical and Warning finding", skill)
        # The verifier comes from main, and the Codex inputs are re-checked last.
        self.assertIn("from a checkout of `origin/main`", skill)
        self.assertIn("Recompute it once more right after the `linked-issue-<n>` run", skill)
        self.assertIn("CODEX_API_KEY", skill)
        # The review can't loop forever: after two Blocking rounds the owner decides.
        self.assertIn("`Owner decides:`", skill)
        self.assertIn("don't merge until the owner", skill)
        self.assertTrue((ROOT / ".github/workflows/codex-review.yml").exists())

    def test_ci_runs_these_tests_when_their_inputs_change(self):
        ci = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        tooling = ci.split("            tooling:\n", 1)[1].split("\n      - ", 1)[0]
        for path in (
            "AGENTS.md",
            "CLAUDE.md",
            "README.md",
            "frontend/README.md",
            "docs/architecture.md",
            ".claude/skills/superday-workflow/**",
            ".github/workflows/ci.yml",
            ".github/review/**",
            ".github/workflows/codex-review.yml",
            ".gitignore",
            ".mcp.json",
            "skills-lock.json",
            ".claude/skills/supabase/**",
            ".claude/skills/supabase-postgres-best-practices/**",
        ):
            self.assertIn(f"- '{path}'", tooling)

    def test_credits_the_source(self):
        self.assertIn("andrej-karpathy-skills", AGENTS)
        self.assertIn("MIT", AGENTS)

    def test_keeps_the_hard_rules(self):
        for rule in (
            "Closes #<issue>",
            "linked-issue-<n>",
            "Never commit on, or push to, `main`",
            "`frontend/**` or `backend/**`, not both",
            "No PR without tests",
            "Codex review",
            "At most 3 open PRs",
            "every merged branch is deleted",
            "Part of #N",
            "git config core.hooksPath .githooks",
        ):
            self.assertIn(rule, AGENTS)

    def test_drops_the_merged_bootstrap_exception(self):
        self.assertNotIn("#132", AGENTS)

    def test_lists_the_checks_for_each_side(self):
        self.assertIn("uv run pytest", AGENTS)
        self.assertIn("npm run test", AGENTS)
        self.assertIn("frontend/AGENTS.md", AGENTS)

    def test_ci_and_the_docs_build_the_frontend(self):
        # Lint, types and unit tests all pass on code that Next.js refuses to build (issue #210).
        ci = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        frontend = ci.split("\n  frontend:\n", 1)[1].split("\n  database:\n", 1)[0]
        self.assertIn("\n      - run: npm run build\n", frontend)
        self.assertNotIn("continue-on-error", frontend)
        for doc in ("AGENTS.md", "README.md", ".claude/skills/superday-workflow/SKILL.md"):
            text = (ROOT / doc).read_text(encoding="utf-8")
            self.assertIn("npm run typecheck && npm run build && npm run test", text, doc)

    def test_warns_that_integration_tests_skip_without_a_database(self):
        self.assertIn("skipped, not failed", AGENTS)
        self.assertIn("TEST_DATABASE_URL=", AGENTS)

    def test_every_named_repo_path_exists(self):
        # Backticked tokens that look like repo files (contain a "/" or end in
        # .md), skipping globs, placeholders and commands.
        paths = {
            token
            for token in re.findall(r"`([^`\s]+)`", AGENTS)
            if ("/" in token or token.endswith(".md"))
            and not any(c in token for c in "*<>")
            and not token.startswith(("node_modules", "@"))
        }
        self.assertTrue(paths)
        # Personal files (CLAUDE.local.md) are named on purpose but never committed.
        ignored = set((ROOT / ".gitignore").read_text(encoding="utf-8").splitlines())
        paths -= ignored
        missing = sorted(p for p in paths if not (ROOT / p.rstrip("/")).exists())
        self.assertEqual(missing, [])


class SupabaseRule(unittest.TestCase):
    # Supabase work follows Supabase's skills and current docs (owner's rule, #136).
    SKILLS = ("supabase", "supabase-postgres-best-practices")

    def test_supabase_skills_are_installed_and_locked(self):
        lock = json.loads((ROOT / "skills-lock.json").read_text(encoding="utf-8"))["skills"]
        for name in self.SKILLS:
            with self.subTest(skill=name):
                self.assertTrue((ROOT / ".claude/skills" / name / "SKILL.md").is_file())
                self.assertEqual(lock[name]["source"], "supabase/agent-skills")

    def test_rule_is_in_agents_md_and_the_workflow_skill(self):
        skill = (ROOT / ".claude/skills/superday-workflow/SKILL.md").read_text(encoding="utf-8")
        for doc, text in (("AGENTS.md", AGENTS), ("superday-workflow", skill)):
            for phrase in (
                "supabase-postgres-best-practices",
                "search_docs",
                "`.mcp.json`",
                "Notes for the reviewer",
                "unreachable",
            ):
                self.assertIn(phrase, text, f"{doc} lacks {phrase}")

    def test_mcp_json_keeps_the_supabase_server(self):
        servers = json.loads((ROOT / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"]
        self.assertTrue(servers["supabase"]["url"].startswith("https://mcp.supabase.com/mcp"))


class DraftRule(unittest.TestCase):
    def test_rule_is_in_agents_md_and_the_workflow_skill(self):
        skill = (ROOT / ".claude/skills/superday-workflow/SKILL.md").read_text(encoding="utf-8")
        for doc, text in (("AGENTS.md", AGENTS), ("superday-workflow", skill)):
            for phrase in (
                "isn't merge-ready is opened as a draft",
                "Merge-ready means",
                "`reviewer` agent has run",
                "depends on has merged",
                "ready for review",
            ):
                self.assertIn(phrase, text, f"{doc} lacks {phrase}")
        self.assertIn("(drafts count)", AGENTS)

    def test_skill_gives_the_commands(self):
        skill = (ROOT / ".claude/skills/superday-workflow/SKILL.md").read_text(encoding="utf-8")
        self.assertIn("-F draft=true", skill)
        self.assertIn("gh api -X POST $R/pulls/<pr#>/ccr/ready_for_review", skill)
        self.assertIn("--jq .draft` prints `false`", skill)
        self.assertIn("`gh pr ready <pr#>`", skill)


class ClaudeCodeSettings(unittest.TestCase):
    settings = json.loads((ROOT / ".claude/settings.json").read_text(encoding="utf-8"))

    def commands(self, event):
        return [h["command"] for group in self.settings["hooks"][event] for h in group["hooks"]]

    def test_env_files_cannot_be_read(self):
        deny = self.settings["permissions"]["deny"]
        self.assertIn("Read(**/.env)", deny)
        self.assertIn("Read(**/.env.local)", deny)

    def test_hooks_are_registered_and_exist(self):
        for event, script in (
            ("PreToolUse", "block-main-push.sh"),
            ("PreToolUse", "protect-migrations.sh"),
            ("PostToolUse", "format-edited-file.sh"),
            ("Stop", "check-on-stop.sh"),
        ):
            self.assertTrue(any(script in c for c in self.commands(event)), (event, script))
            self.assertTrue((ROOT / ".claude/hooks" / script).is_file(), script)

    def test_personal_files_are_gitignored(self):
        ignored = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        self.assertIn("CLAUDE.local.md", ignored)
        self.assertIn(".claude/settings.local.json", ignored)

    def test_reviewer_agent_is_read_only(self):
        text = (ROOT / ".claude/agents/reviewer.md").read_text(encoding="utf-8")
        tools = re.search(r"^tools: (.+)$", text, re.M).group(1)
        self.assertEqual({t.strip() for t in tools.split(",")}, {"Read", "Grep", "Glob"})


if __name__ == "__main__":
    unittest.main()
