# Linked issue deployment smoke test

Run after the workflow reaches the default branch. Use two disposable PRs with distinct head commits in a test repository containing the deployed workflow. Use the workflow's normal GitHub token permissions. Only merge the valid fixture in the disposable repository.

1. Target the default branch. In the first PR, write a visible closing line naming one open issue. In the second, leave the description empty and link a different open issue only through Development.
2. For each PR, set `R=repos/OWNER/REPO` and `n` to its number. Run the following from the checkout with the pinned checker requirements installed.

```bash
sha=$(gh api "$R/pulls/$n" --jq .head.sha)
nonce=smoke-$(python3 -c 'import uuid; print(uuid.uuid4())')
gh workflow run pr-linked-issue.yml --repo "${R#repos/}" -f "pr=$n" -f "nonce=$nonce"
gh api "$R/actions/workflows/pr-linked-issue.yml/runs?event=workflow_dispatch&per_page=50" \
  --jq ".workflow_runs[] | select(.display_title == \"Linked issue · PR #$n · $nonce\") | [.id,.status,.conclusion]"
```

Repeat the last command until this exact run completes. Inspect the log with `gh run view RUN_ID --repo "${R#repos/}" --log`. Check the current head and the terminal status.

```bash
test "$sha" = "$(gh api "$R/pulls/$n" --jq .head.sha)"
gh api "$R/commits/$sha/status" --jq '.statuses[] | select(.context=="linked-issue-'"$n"'") | [.state,.description]'
gh api "$R/pulls/$n" | python3 .github/pr-issue/linked_issue.py fingerprint
```

The first run and status must both be success, with the expected issue, PR number and fingerprint. The second run and status must both be failure, with the checker reporting a linked issue without a closing keyword. A GraphQL or permission failure fails this test. Remove the sidebar link and repeat on the second PR to confirm the missing-reference failure. Keep the second issue open as a control. In the disposable repository, follow the merge checklist for the valid fixture, including the fresh dispatch and fixed payload. Run the closure command and read-only audit in step 7. Require the first issue closed, the control issue still open, and the recorded head and issue accepted by the helper. Save the run URLs, conclusions, commit statuses and merge SHA. Exercise the separate fallback with the mocked closure tests so there is no need to reopen an issue or manufacture a failed GitHub closure. Close the remaining disposable fixtures after testing.
