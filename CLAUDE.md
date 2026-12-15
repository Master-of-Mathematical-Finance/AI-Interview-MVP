# Superday (AI-Interview-MVP): agent rules

Follow the `superday-workflow` skill (`.claude/skills/superday-workflow/SKILL.md`) for every change: issue → branch → tested commits → PR → CI + GPT review → merge → delete branch. The frontend has its own notes in `frontend/AGENTS.md`.

## Every PR links a specific issue

(Owner's rule, 2026-12-15.)

- Never open a PR without an issue. Open the issue first (user story plus testable acceptance criteria), or find the existing one.
- The PR description links exactly one issue, the one it completes, on a line of its own that says only `Closes #<issue>` (`Fixes` and `Resolves` also work), with a blank line before and after, not in a list, quote, code or HTML comment. The PR targets `main`: GitHub only closes linked issues for PRs into the default branch. The `Linked issue` check asks GitHub which issues merging would close and sets the `linked-issue` status on the PR's head: it fails unless that is exactly one open issue of this repo the description names it on its closing line, and no commit message or the PR title has a closing keyword for any other issue (those land on `main` and GitHub closes what they name; write `Part of #N` instead). Never merge without a successful `linked-issue` status on the head being merged, from a run started right before the merge (see the skill's merge checklist). The one exception is #132, the PR that adds the check: it can't run before it merges, so it follows the skill's one-time bootstrap check instead.
- Merging the PR into `main` closes that issue. After every merge, confirm the issue is closed (`gh api repos/master-of-mathematical-finance/ai-interview-mvp/issues/<issue> --jq .state`); if it is still open, close it through the API as completed.
- Work that doesn't fit the issue gets its own issue and its own PR.

## Other hard rules (details in the skill)

- Never commit on, or push to, `main`.
- A PR touches either `frontend/**` or `backend/**`, never both; `supabase/**`, `.github/**`, `.claude/**`, `docs/**` and root files (`README.md`, `CLAUDE.md`) are infra.
- No PR without tests; every PR passes CI and its GPT review before it is merged.
- At most 3 open PRs; every merged branch is deleted.
