# Superday (AI-Interview-MVP): agent instructions

This is the one rules file for every coding agent. Codex, OpenCode and Kilo Code read `AGENTS.md` directly; Claude Code loads it through `CLAUDE.md`, which holds only `@AGENTS.md`. Edit this file, never `CLAUDE.md`.

## The project

Superday is spoken mock-interview practice for UofT MMF students: pick a role track, answer questions to an AI interviewer, get per-question scores. Product context is in `PRODUCT.md`, architecture in `docs/architecture.md`, the visual system in `DESIGN.md`.

| Path | Stack | Checks (run from that folder; all must pass before a PR) |
|---|---|---|
| `backend/` | FastAPI, Python 3.13, `uv` | `uv run ruff check . && uv run black --check . && uv run pytest` |
| `frontend/` | Next.js App Router, TypeScript | `npm run format:check && npm run lint && npm run typecheck && npm run test` |
| `supabase/` | migrations, seed, pgTAP tests | run by CI's database job |

Read `frontend/AGENTS.md` before touching the frontend: its Next.js version differs from what you know, and its docs ship in `node_modules/next/dist/docs/`.

## How to work

These four habits come from [andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) (MIT). They favor care over speed; on a trivial change, use judgment.

### 1. Think before coding

- State your assumptions. If the request has more than one reading, say which ones and ask; don't pick one silently.
- If something is unclear or contradicts the code, stop and name what is confusing.
- If a simpler approach exists, say so, and push back when the request would make things worse.

### 2. Simplicity first

- Write the least code that solves the problem. No features, options or abstractions nobody asked for.
- No error handling for cases that cannot happen. Handle the ones that can (bad user input, OpenAI or Supabase failures) at the boundary.
- If it could be a third as long, rewrite it. Ask: would a senior engineer call this overcomplicated?

### 3. Surgical changes

- Every changed line traces back to the issue. Don't reformat, rename or "improve" code next to yours.
- Match the existing style, even where you'd choose differently.
- Remove imports, variables and functions your change left unused. Mention other dead code you notice; don't delete it.
- Work that doesn't fit the issue gets its own issue and PR.

### 4. Goal-driven execution

- Turn the task into checks you can run: a bug fix starts with a failing test that reproduces it; a feature maps each acceptance criterion to a test; a refactor keeps the tests green before and after.
- For multi-step work, write the plan as `step → how it's verified`, then loop until every check passes.
- Report what you verified and how. If a check was skipped or fails, say so.

## Repo rules (hard)

Every change goes **issue → branch → tested commits → PR → CI + GPT review → merge → delete branch**. Follow `.claude/skills/superday-workflow/SKILL.md` step by step; it has the exact commands and the merge checklist. In short:

- **Issue first.** Never open a PR without one: a user story plus testable acceptance criteria, labelled `frontend`, `backend` or `infra`.
- **Every PR closes exactly one issue.** (Owner's rule, 2026-12-15.) The description has a standalone `Closes #<issue>` line, and the PR targets `main`. Commit messages never use a closing keyword for another issue; write `Part of #N`. Never merge without a fresh, successful `linked-issue-<n>` status on the head being merged. After the merge, confirm the issue is closed.
- **Never commit on, or push to, `main`.** The `.claude/hooks/block-main-push.sh` hook enforces it; don't work around it.
- **Enable the pre-commit hook** once per clone: `git config core.hooksPath .githooks`. `.githooks/pre-commit` checks the staged files (no commit on `main`, one side per commit, `CLAUDE.md` stays `@AGENTS.md`, no env files or keys, ruff/black and prettier/eslint). Fix what it reports; never commit with `--no-verify`.
- **Frontend and backend never share a PR.** A PR touches `frontend/**` or `backend/**`, not both. `supabase/**`, `.github/**`, `.claude/**`, `docs/**` and root files (`README.md`, `AGENTS.md`, `CLAUDE.md`) are infra. A feature that needs both sides is two issues and two PRs, backend first.
- **No PR without tests**, and every PR passes CI and its GPT review (all findings fixed or answered) before it merges.
- **At most 3 open PRs**, and every merged branch is deleted.
- **Secrets stay out of the repo.** Never write `AI_REVIEW_API_KEY`, Supabase keys or OpenAI keys in a file, commit, issue, PR or comment. Unit tests mock OpenAI and Supabase; they never call real services.
