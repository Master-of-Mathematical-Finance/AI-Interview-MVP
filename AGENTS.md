# Superday (AI-Interview-MVP): agent instructions

This is the one rules file for every coding agent. Codex, OpenCode and Kilo Code read `AGENTS.md` directly; Claude Code loads it through `CLAUDE.md`, which holds only `@AGENTS.md`. Edit this file, never `CLAUDE.md`. Personal notes go in an untracked `CLAUDE.local.md`.

## Checks

| Side | Run from | All checks (must pass before a PR is opened, or marked ready if a draft) | One test |
|---|---|---|---|
| backend | `backend/` | `uv run ruff check . && uv run black --check . && uv run pytest` | `uv run pytest tests/test_auth.py::<test name>` |
| frontend | `frontend/` | `npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test` | `npx vitest run <path to .test.tsx>` |
| database | repo root | `npx supabase@3.6.0 start`, then `npx supabase@3.6.0 test db` | |

Enable the git hook once per clone: `git config core.hooksPath .githooks`. `.githooks/pre-commit` checks the staged files. Fix what it reports; never commit with `--no-verify`.

## Gotchas

- `backend/tests/integration/` is **skipped, not failed**, when `TEST_DATABASE_URL` is unset, so a green `pytest` may not have run it. When you change SQL, the repository layer or the voice-call quota, start local Supabase and run `TEST_DATABASE_URL=postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres uv run pytest`.
- Read `frontend/AGENTS.md` before touching the frontend: its Next.js version differs from what you know, and its docs ship in `node_modules/next/dist/docs/`.
- A migration already on `main` may be applied to a database: never edit it, add a new one. A hook and CI enforce this.
- Unit tests mock OpenAI and Supabase at the boundary; they never call real services.
- **Supabase changes follow Supabase's current docs, not memory.** (Owner's rule, 2026-12-15.) Before writing Supabase-related code, config or docs (migrations, `supabase/config.jsonc`, auth settings, email templates, client code that calls Supabase), load the relevant Supabase skill (`.claude/skills/supabase/`, and `.claude/skills/supabase-postgres-best-practices/` for SQL) and check current behaviour with the Supabase MCP server from `.mcp.json` (`search_docs`, and project tools where needed). Cite what you checked in the PR's "Notes for the reviewer". If the MCP is unreachable, say so in the PR instead of guessing.

## How to work

Adapted from [andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) (MIT).

1. **Think before coding.** State your assumptions. If the request has more than one reading, or contradicts the code, say so and ask; don't pick one silently. If a simpler approach exists, push back. When something confuses you, stop and say what is unclear instead of guessing.
2. **Simplicity first.** Write the least code that solves the issue: no features, options or abstractions nobody asked for, and no error handling for cases that can't happen. If 200 lines could be 50, rewrite it.
3. **Surgical changes.** Every changed line traces back to the issue. Don't reformat, rename or "improve" code next to yours, and match the existing style. Remove what your change left unused; mention other dead code, don't delete it.
4. **Goal-driven execution.** Turn the task into checks: a bug fix starts with a failing test, each acceptance criterion gets a test, a refactor keeps the tests green. For several steps, write a short plan with the check for each. Report the commands you ran and their results, and say so if a check was skipped or fails.

These favour care over speed; for a trivial change, use judgment.

## Review guidelines

For any code reviewer, including Codex on GitHub (it reads this heading). Treat each of these as P1:

- A backend route that reads or changes a user's data without `CurrentUserDep`, or a repository query that isn't filtered by that user's `user_id`.
- A new table in `supabase/migrations/` without row level security and its policies.
- A secret (OpenAI key, Supabase secret key) sent to the browser, logged, returned in a response, or read through a `NEXT_PUBLIC_` variable.
- Audio, text or a voice call whose size, length or quota is no longer checked on the server.

## Repo rules (hard)

Every change goes **issue → branch → tested commits → PR → CI + Codex review → merge → delete branch**. Follow `.claude/skills/superday-workflow/SKILL.md`; it has the exact commands and the merge checklist. In short:

- **Issue first.** Never open a PR without one: a user story plus testable acceptance criteria, labelled `frontend`, `backend` or `infra`.
- **Every PR closes exactly one issue.** (Owner's rule, 2026-12-15.) The description has a standalone `Closes #<issue>` line, and the PR targets `main`. Commit messages never use a closing keyword for another issue; write `Part of #N`. Never merge without a fresh, successful `linked-issue-<n>` status on the head being merged. After the merge, confirm the issue is closed.
- **Never commit on, or push to, `main`.** Hooks enforce it; don't work around them.
- **Frontend and backend never share a PR.** A PR touches `frontend/**` or `backend/**`, not both (CI checks). `supabase/**`, `.github/**`, `.claude/**`, `.githooks/**`, `docs/**` and root files (`README.md`, `AGENTS.md`, `CLAUDE.md`) are infra. A feature that needs both sides is two issues and two PRs, backend first.
- **No PR without tests**, and every PR passes CI and its Codex review (`codex-review` status green; every Critical and Warning finding fixed or answered) before it merges.
- **A PR that isn't merge-ready is opened as a draft.** (Owner's rule, 2026-12-20.) Merge-ready means its work is complete: every local check passes, the `reviewer` agent has run, and any PR it depends on has merged. Mark it ready for review once it is (the Codex review runs then); a draft is never merged.
- **At most 3 open PRs** (drafts count), and every merged branch is deleted.
- **Secrets stay out of the repo.** Never write Supabase keys or OpenAI keys in a file, commit, issue, PR or comment.
