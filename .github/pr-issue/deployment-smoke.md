# Linked issue deployment smoke test

Run after the workflow reaches the default branch. Use two disposable PRs with distinct head commits in a test repository containing the deployed workflow. Use the workflow's normal GitHub token permissions. Do not merge either fixture.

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
gh api "$R/commits/$sha/status" --jq '.statuses[] | select(.context=="linked-issue") | [.state,.description]'
gh api "$R/pulls/$n" | python3 .github/pr-issue/linked_issue.py fingerprint
```

The first run and status must both be success, with the expected issue, PR number and fingerprint. The second run and status must both be failure, with the checker reporting a linked issue without a closing keyword. A GraphQL or permission failure fails this test. Remove the sidebar link and repeat on the second PR to confirm the missing-reference failure. Close disposable fixtures after testing.
