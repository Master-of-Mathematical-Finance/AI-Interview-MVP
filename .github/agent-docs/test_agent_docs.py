"""Checks that AGENTS.md is the single agent-rules file and stays accurate."""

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
            "### 1. Think before coding",
            "### 2. Simplicity first",
            "### 3. Surgical changes",
            "### 4. Goal-driven execution",
        ):
            self.assertIn(heading, AGENTS)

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
            "GPT review",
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
        missing = sorted(p for p in paths if not (ROOT / p.rstrip("/")).exists())
        self.assertEqual(missing, [])


if __name__ == "__main__":
    unittest.main()
