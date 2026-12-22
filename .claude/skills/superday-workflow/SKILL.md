---
name: superday-workflow
description: The required development workflow for the Superday (AI-Interview-MVP) repo. Use before starting any feature, fix, refactor, migration, or config change in this repository, and whenever opening issues, branching, committing, pushing, opening pull requests, or responding to PR review. Covers issue-first planning, separate frontend/backend issues and PRs, branch naming, regular pushes, unit tests per acceptance criterion, CI, the Codex review that every PR must pass before it is merged, and deleting the branch after every merge.
---

# Superday development workflow

Every change in this repo goes **issue → branch → tested commits → PR → CI + Codex review → merge → delete branch**. Nothing lands on `main` any other way.

Repo: `master-of-mathematical-finance/ai-interview-mvp`. In cloud sessions only `gh api` (REST) works; `gh pr` and `gh issue` are refused. Shorthand below: `R=repos/master-of-mathematical-finance/ai-interview-mvp`.

## Hard rules

- **Never commit on, or push to, `main`.** The `.claude/hooks/block-main-push.sh` hook enforces this because GitHub branch protection is not available on this plan. Do not work around the hook.
- **Every PR links one specific issue, and merging it closes that issue.** (Owner's rule, 2026-12-15.) Open the issue first, then name it with a closing keyword in visible prose in the PR description. Prefer a standalone `Closes #<issue>` line. Sentences, list items, `Fixes` and `Resolves` also work. Avoid code, HTML and links. Always target `main` (GitHub closes linked issues only for PRs into the default branch). The `Linked issue` workflow (`.github/workflows/pr-linked-issue.yml`) asks GitHub which issues the PR will close and sets the `linked-issue-<n>` status on the head commit: success only when merging closes exactly one open issue of this repo, the description names that same issue in visible prose (a separate line is recommended) (a link made only in the Development sidebar doesn't count), no commit message has a closing keyword for any other issue (commit messages land on `main` too; write `Part of #N`), and the PR targets `main`. One issue per PR: if the work grows, open a new issue and a new PR rather than stretching the old one. After the merge, check the issue is closed (`gh api $R/issues/<issue> --jq .state` prints `closed`); if GitHub didn't close it, close it with `gh api -X PATCH $R/issues/<issue> -f state=closed -f state_reason=completed`.
- **Frontend and backend are always separate.** A single issue or PR touches either `frontend/**` or `backend/**`, never both. Database migrations (`supabase/**`), tooling (`.github/**`, `.claude/**`, `.githooks/**`, `docs/**`) and root files (`README.md`, `AGENTS.md`, `CLAUDE.md`) are `infra`. If a feature needs both sides, open two issues and two PRs, and land the backend first (the API contract is the dependency). The `PR scope` workflow (`.github/workflows/pr-scope.yml`) checks this, and that no merged migration changed, on every push and every base change. Before merging, its latest run for the head you merge must be `success`: `gh api "$R/actions/workflows/pr-scope.yml/runs?head_sha=<head sha>&per_page=1" --jq '.workflow_runs[0].conclusion'`. If you retargeted the PR, wait for the run that change started.
- **A PR that isn't merge-ready is opened as a draft.** (Owner's rule, 2026-12-20.) Merge-ready means its work is complete: every check in step 4 passes, the `reviewer` agent has run, and any PR it depends on has merged. Open it as a draft until then, and mark it ready for review once it is (step 5). The Codex review skips drafts; it reviews the PR when it is marked ready. A draft is never merged.
- **Don't let PRs pile up.** Keep at most 3 open PRs, drafts included. Merge each one as soon as CI is green and its Codex review is addressed, before starting more work on top of it. Avoid long stacks: after a merge, branch the next issue from a fresh `main`. (The owner asked for this on 2026-12-11: "doing some merge pls. dont leave too many prs.")
- **Every PR is reviewed by Codex.** (Owner's rule, 2026-12-21; it replaces the earlier third-party review app.) No PR is merged until its Codex review covers the PR's **latest head commit** and its current title, description and base, and every Critical and Warning finding is addressed (fixed, or answered in a PR comment with the reason it doesn't apply). Info findings are optional. Before merging, check all of these:
  0. The PR is not a draft: `gh api $R/pulls/<n> --jq .draft` prints `false`.
  1. The `codex-review` commit status on the head you are about to merge is **success**, and its description (`<verdict> · PR #<n> · inputs <fp>`, the verdict being `Looks good` or `Changes requested`, perhaps with a truncation note) names this PR and the PR's current inputs. The review job sets it to pending on every push, edit (title, description, base) or ready-for-review, and to success or failure when it finishes, so an older review never counts. Recompute the fingerprint from the live PR and compare. Run the helper from a checkout of `origin/main` (as the merge steps do), never from the PR's branch, whose copy of the reviewer is the code under review:
     ```bash
     gh api $R/commits/<head sha>/status --jq '.statuses[] | select(.context=="codex-review")'
     pr=$(gh api $R/pulls/<n>)
     PR_NUMBER=<n> PR_TITLE="$(jq -r .title <<<"$pr")" PR_BODY="$(jq -r '.body // ""' <<<"$pr")" \
     BASE_SHA="$(jq -r .base.sha <<<"$pr")" HEAD_SHA="$(jq -r .head.sha <<<"$pr")" \
       python3 .github/review/codex_review.py fingerprint
     ```
     If it differs, the review covered an older title, description or base: wait for the new run. Recompute it once more right after the `linked-issue-<n>` run in step 3, just before the merge call: an edit in between leaves the Codex review on older inputs. If none starts (the base moved without a PR event), merge `main` into the branch and push, which starts one.
  2. Its comment (by `github-actions[bot]`, first lines `<!-- codex-review -->` and `<!-- head: <full head sha> -->`) has every Critical and Warning finding fixed or answered, and has no truncation warning (or you reviewed the unreviewed part yourself). Answer a finding in a PR comment (not a review thread): the next review reads earlier reviews and the maintainers' answers, and doesn't raise an answered finding as Critical again.
  2a. **The loop stops after two rounds.** When two earlier heads were already reviewed as **Blocking issues**, a third Blocking result sets the status to success with a description starting `Owner decides:`. Such a status is not a pass: don't merge until the owner, in the conversation, has read the remaining findings and said to merge. Fix what is real before asking.
  3. The `linked-issue-<n>` status on that head is **success**, from a run you start right before merging, and it was judged on the PR's current description and base. A success can go stale without any PR event (someone closes the issue), so re-run it and wait for **that exact run**:
     ```bash
     nonce=merge-$(date +%s)-$RANDOM
     gh api -X POST $R/actions/workflows/pr-linked-issue.yml/dispatches -f ref=main -f "inputs[pr]=$n" -f "inputs[nonce]=$nonce"
     gh api "$R/actions/workflows/pr-linked-issue.yml/runs?event=workflow_dispatch&per_page=20" \
       | python3 .github/pr-issue/linked_issue.py dispatch-run "$n" "$nonce"
     ```
     Repeat the last command about every 15 seconds for at most 5 minutes until that run is `completed`; its conclusion must be `success`. If the run never shows up, or ends `cancelled` (GitHub keeps only one pending run per PR, so a later PR event can replace a queued one), the check has **not** passed: dispatch again with a fresh nonce. A failed manual head lookup cannot replace the old status because the SHA is unknown. An older green status never counts. Never merge on a run you did not see succeed. Then the status on the head you will merge must read `success` with description `Closes #<issue> · PR #<n> · inputs <fp>`, and `<fp>` must equal the fingerprint of the live PR:
     ```bash
     pip install --require-hashes -r .github/pr-issue/requirements.txt   # once per session
     fp=$(gh api "$R/pulls/$n" | python3 .github/pr-issue/linked_issue.py fingerprint)
     # Set run_url to the exact successful nonce-matched run's html_url.
     gh api "$R/commits/$sha/status" --jq '.statuses[] | select(.context=="linked-issue-'"$n"'")' | python3 .github/pr-issue/linked_issue.py verify-run "$run_url" "$n" "$issue" "$fp" || exit 1
     ```
     Only the workflow can read the PR's closing references (GraphQL `closingIssuesReferences`, which includes issues linked in the Development sidebar); cloud sessions can't. So **its run is the last check before the merge call**: dispatch it after every other check has passed (CI, Codex review, the issue's state), and once its status reads success for this PR and `<fp>`, merge straight away, pinned to that head (`-f sha=<head sha>`). If anything else needed fixing after the run, dispatch it again. What stays unguarded is the seconds between that run's GraphQL read and the merge call (an edit, an issue closed, or a second issue linked in the sidebar); the post-merge check in step 7 looks for its effect, and a wrongly closed issue is reopened by hand. Runs for one PR are serialized; each sets pending before it asks GitHub, fails if the head moved during the check, and binds its success to the description and base it read, so neither an older run, a failed one nor a later edit can pass for the current PR.

  A push or an edit to the title, description or base starts a new review; wait for it. If the review job fails because `CODEX_API_KEY` is missing or the API is down, don't merge: tell the owner and wait.
- **Merging:** the owner has asked Claude to merge PRs that meet the bar above. Merge through the API with a merge commit, pinned to the head commit the review covered, so a later push can't slip in unreviewed: `payload=$(gh api "$R/pulls/$n" | python3 .github/pr-issue/linked_issue.py merge-payload "$n" "$sha" "$fp" "$issue") && gh api -X PUT "$R/pulls/$n/merge" --input - <<<"$payload"` (GitHub refuses the merge if the head has moved). Use the reviewed PR number, head SHA, and linked-issue fingerprint from the successful status with the helper. This is a best-effort metadata check under the delegated merge decision. GitHub can pin a SHA but cannot atomically guard PR metadata. It fixes the title to `Merge pull request #<n>` and message to a verified record of the PR number, head SHA and issue number so the merge itself adds no closing keywords. Never override these fields. Never merge by pushing to `main`. Never approve your own PR, and never merge with failing CI or unaddressed review findings.
- **Every merge deletes its branch.** (Owner's rule, 2026-12-12.) The `Delete merged branch` workflow (`.github/workflows/delete-merged-branch.yml`) deletes a PR's branch as soon as it merges. It keeps the branch only if someone pushed to it after the merge, it is `main`, it comes from a fork, or an open PR still uses it as its head or base. After every merge, confirm the branch is gone: `git ls-remote --heads origin <branch>` prints nothing. If it is still there, read that workflow run's log for why it was kept, fix the cause (for example, retarget a PR stacked on it to `main`), then run the workflow by hand (Actions → Delete merged branch → Run workflow); a manual run sweeps every merged branch still left. Turning on **Automatically delete head branches** (Settings → General) is a second safety net. Outside cloud sessions you may also delete a branch that still points at the merged head: `git push --force-with-lease=<branch>:<merged head sha> origin --delete <branch>` (the main-push hook allows exactly this command, on its own, for any branch but `main`). Cloud sessions' git proxy refuses branch deletes; if a branch can't be deleted, tell the owner which one.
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

- **Supabase work starts from Supabase's docs.** (Owner's rule, 2026-12-15.) Before writing any Supabase-related code, config or docs (migrations, `supabase/config.jsonc`, auth settings, email templates, client code that calls Supabase), load the relevant Supabase skill (`supabase`, and `supabase-postgres-best-practices` for SQL) and check current behaviour with the Supabase MCP server configured in `.mcp.json`: `search_docs`, plus project tools where needed. Cite what you checked in the PR's "Notes for the reviewer". If the MCP is unreachable, say so in the PR instead of guessing.
- Write the failing test first, then the code (see the `test-driven-development` skill).
- Commit each working step with a clear message (`git-workflow-and-versioning` skill) and **push after every commit or two**; do not save everything for the end:
  ```bash
  git push -u origin claude/<branch>
  ```
- Before each push, keep up with `main`: `git fetch origin main && git merge --no-edit origin/main` (merge, don't rebase a pushed branch).
- End every commit message with the attribution lines the session asks for.

## 4. Tests and checks (must pass locally before the PR is opened, or marked ready if a draft)

| Side | Run from | Commands |
|---|---|---|
| backend | `backend/` | `uv run ruff check . && uv run black --check . && uv run pytest` (format with `uv run black .`) |
| frontend | `frontend/` | `npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test` (format with `npm run format`) |

- Backend tests: pytest + `httpx.AsyncClient`/`TestClient`; mock OpenAI and Supabase at the boundary, never call real services in unit tests.
- Frontend tests: Vitest + React Testing Library; mock `fetch`, Supabase and the realtime session.
- Paste the summary line of the test output into the PR body.
- Before opening the PR (or marking a draft ready), have the read-only `reviewer` agent (`.claude/agents/reviewer.md`) check the diff against the issue's acceptance criteria, and fix the gaps it reports.

## 5. Open the PR

```bash
gh api $R/pulls -f title="<title>" -f head=claude/<branch> -f base=main -F body=@pr.md --jq '.number,.html_url'
gh api $R/issues/<pr#>/labels -f 'labels[]=backend'
```

If the PR isn't merge-ready yet (see Hard rules), open it as a draft by adding `-F draft=true` to the first command. Once it is merge-ready, mark it ready for review (`gh pr ready` is refused in cloud sessions):

```bash
gh api -X POST $R/pulls/<pr#>/ccr/ready_for_review
```

Outside cloud sessions, `gh pr ready <pr#>` does the same.

The body follows `.github/pull_request_template.md`: `Closes #<issue>`, what changed, a table mapping each acceptance criterion to its test, and the test output. Then subscribe to the PR's activity so CI results and review comments arrive in the session.

## 6. Codex review (a different model)

- `.github/workflows/codex-review.yml` reviews every PR that isn't a draft, on every push, edit and ready-for-review, with the official Codex CLI and the owner's provider settings (model `gpt-6.2-sol` through `https://api.aicode007.com/v1`, high reasoning effort and verbosity). `.github/review/codex_review.py` sends the review rules (`.github/review/review-prompt.md`), the PR, its linked issues and the diff, then posts one comment that starts with `<!-- codex-review -->` and `## Codex review (<sha7>)`. To change the model or endpoint, edit `CODEX_MODEL` / `CODEX_BASE_URL` in that workflow.
- The key is the `CODEX_API_KEY` secret of the `codex-review` environment (Settings → Environments), whose deployment branches are limited to the default branch: `pull_request_target` runs the workflow file from the PR's base, so only `main`'s reviewed copy may read the key, and only PRs into `main` are reviewed. Never write the key in a file, commit, issue, PR or comment.
- The `codex-review` status fails on a **Blocking issues** verdict (any Critical finding), when the reply has no verdict, or when the key or API is missing. **Changes requested** (Warnings, no Critical) passes the status, but each Warning must still be fixed or answered before merging. Re-running the review for the same head updates its comment instead of adding another.
- For safety, the review job (`pull_request_target`) holds the key but never runs PR code. It uses the reviewer script and rules from `main` and reads the PR only as a diff, and Codex runs read-only as an unprivileged user that never sees the key (a local forwarder adds it). So changes to the reviewer take effect after they merge. The PR's copy of the reviewer is tested by the `tooling` job in `.github/workflows/ci.yml`.
- When the review or CI arrives, use the `pr-address-feedback` skill: for each review finding, either fix it (new commit, push) or reply with the reason it doesn't apply. Never skip, disable, or delete a test to get CI green.
- When CI is green and every finding is addressed, merge the PR (see Hard rules) and tell the user.

## 7. After merge

After confirming the PR merged, run the closure command below with the verified owner/name and issue number from the final check. It confirms closure and closes a still-open issue as completed. Investigate any error. Check the linked issue closed (see Hard rules), and that the merge closed **no other issue** (a sidebar link added in the last seconds would): list the issues closed since the merge and read who closed each.
```bash
closure=0
python3 .github/pr-issue/audit_merge.py Master-of-Mathematical-Finance/AI-Interview-MVP "$n" --ensure-closed "$issue" || closure=$?
python3 .github/pr-issue/audit_merge.py Master-of-Mathematical-Finance/AI-Interview-MVP "$n" || exit 1
test "$closure" -eq 0 || exit 1
```
This audit covers this repository only. REST closure events may lack both a matching commit ID and the merger as actor. Such closures can be missed, so compare the merged PR’s GitHub closing references with the pre-merge record as well. It cannot detect a cross-repository link added after the final check. The read-only audit paginates issues and events every 15 seconds through a full two minutes and reports all candidate issue numbers. Expect only the linked issue. If it is missing, verify its state directly and inspect the timeline. Anything else it prints is only a **candidate**: the merger may have closed it by hand in the same two minutes. Inspect the specific closed event. Only reopen if its commit_id matches the merge commit or a commit introduced by this PR with a closing keyword for that issue. A cross-reference or timing alone cannot establish causation. Leave ambiguous cases unchanged and report them to the owner. The `Delete merged branch` workflow deletes the merged branch; check that `git ls-remote --heads origin <branch>` prints nothing. If the branch is the base of another open PR, the workflow keeps it: retarget that PR to `main` first (`gh api -X PATCH $R/pulls/<n> -f base=main`), then run the workflow by hand to sweep it. To preview a sweep without deleting anything: `DRY_RUN=1 REPO=master-of-mathematical-finance/ai-interview-mvp python3 .github/branches/delete_merged_branch.py sweep`. Start the next issue from a fresh `origin/main`.
