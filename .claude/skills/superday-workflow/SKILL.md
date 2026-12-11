---
name: superday-workflow
description: The required development workflow for the Superday (AI-Interview-MVP) repo. Use before starting any feature, fix, refactor, migration, or config change in this repository, and whenever opening issues, branching, committing, pushing, opening pull requests, or responding to PR review. Covers issue-first planning, separate frontend/backend issues and PRs, branch naming, regular pushes, unit tests per acceptance criterion, CI, and the Claude Sonnet review that every PR must pass before a human merges it.
---

# Superday development workflow

Every change in this repo goes **issue → branch → tested commits → PR → CI + Sonnet review → merge**. Nothing lands on `main` any other way.

Repo: `master-of-mathematical-finance/ai-interview-mvp`. In cloud sessions only `gh api` (REST) works; `gh pr` and `gh issue` are refused. Shorthand below: `R=repos/master-of-mathematical-finance/ai-interview-mvp`.

## Hard rules

- **Never commit on, or push to, `main`.** The `.claude/hooks/block-main-push.sh` hook enforces this because GitHub branch protection is not available on this plan. Do not work around the hook.
- **Frontend and backend are always separate.** A single issue or PR touches either `frontend/**` or `backend/**`, never both. Database migrations (`supabase/**`) and tooling (`.github/**`, `.claude/**`, `docs/**`) are `infra`. If a feature needs both sides, open two issues and two PRs, and land the backend first (the API contract is the dependency).
- **Don't let PRs pile up.** Keep at most 3 open PRs. Merge each one as soon as CI is green and its Sonnet review is addressed, before starting more work on top of it. Avoid long stacks: after a merge, branch the next issue from a fresh `main`. (The owner asked for this on 2026-12-11: "doing some merge pls. dont leave too many prs.")
- **Merging:** the owner has asked Claude to merge PRs that meet the bar above. Merge through the API with a merge commit (`gh api -X PUT $R/pulls/<n>/merge -f merge_method=merge`), never by pushing to `main`. Never approve your own PR, and never merge with failing CI or unaddressed review findings. The one exception is a review job that fails only because `ANTHROPIC_API_KEY` is missing; say so to the owner.
- **No PR without tests.** Each acceptance criterion maps to at least one unit test.

## 1. Issue first

Before writing code, open (or find) the issue. Use the templates' structure: a user story, then acceptance criteria as testable checkboxes.

```bash
gh api $R/issues -f title="<imperative title>" -F body=@issue.md -f 'labels[]=backend'   # or frontend / infra
```

- One label of `frontend`, `backend`, `infra` per issue; add `bug` or `enhancement` if useful.
- Acceptance criteria must be checkable by a test or a concrete observation ("`GET /health` returns 200 with `{"status":"ok"}`", not "health check works").
- Check `gh api "$R/issues?state=open&labels=backend"` first to avoid duplicates.
- For UI issues, run `/impeccable shape <surface>` before building and link the brief in the issue.

## 2. Branch

```bash
git fetch origin main
git checkout -b claude/<fe|be|infra>-<issue#>-<short-slug> origin/main
```

Example: `claude/be-7-sessions-api`. One branch per issue.

## 3. Build in small, pushed steps

- Write the failing test first, then the code (see the `test-driven-development` skill).
- Commit each working step with a clear message (`git-workflow-and-versioning` skill) and **push after every commit or two**; do not save everything for the end:
  ```bash
  git push -u origin claude/<branch>
  ```
- Before each push, keep up with `main`: `git fetch origin main && git merge --no-edit origin/main` (merge, don't rebase a pushed branch).
- End every commit message with the attribution lines the session asks for.

## 4. Tests and checks (must pass locally before the PR)

| Side | Run from | Commands |
|---|---|---|
| backend | `backend/` | `uv run ruff check . && uv run ruff format --check . && uv run pytest` |
| frontend | `frontend/` | `npm run lint && npm run typecheck && npm run test` |

- Backend tests: pytest + `httpx.AsyncClient`/`TestClient`; mock OpenAI and Supabase at the boundary, never call real services in unit tests.
- Frontend tests: Vitest + React Testing Library; mock `fetch`, Supabase and the realtime session.
- Paste the summary line of the test output into the PR body.

## 5. Open the PR

```bash
gh api $R/pulls -f title="<title>" -f head=claude/<branch> -f base=main -F body=@pr.md --jq '.number,.html_url'
gh api $R/issues/<pr#>/labels -f 'labels[]=backend'
```

The body follows `.github/pull_request_template.md`: `Closes #<issue>`, what changed, a table mapping each acceptance criterion to its test, and the test output. Then subscribe to the PR's activity so CI results and review comments arrive in the session.

## 6. Review by a different model

- `.github/workflows/ai-review.yml` runs Claude Sonnet (`claude-sonnet-5-5`, a different model from the one writing code) on every PR update via `anthropics/claude-code-action`, and it posts its review as a PR comment marked `<!-- ai-review -->`. The prompt is `.github/review/review-prompt.md`. To change the reviewer model, edit `REVIEW_MODEL` in that workflow. CI runs in `.github/workflows/ci.yml`.
- When the review or CI arrives, use the `pr-address-feedback` skill: for each review finding, either fix it (new commit, push) or reply with the reason it doesn't apply. Never skip, disable, or delete a test to get CI green.
- When CI is green and every finding is addressed, merge the PR (see Hard rules) and tell the user.

## 7. After merge

Delete the merged branch, unless it is the base of another open PR: retarget that PR to `main` first (`gh api -X PATCH $R/pulls/<n> -f base=main`). Start the next issue from a fresh `origin/main`.
