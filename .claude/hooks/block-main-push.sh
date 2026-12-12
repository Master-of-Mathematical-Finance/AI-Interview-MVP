#!/usr/bin/env bash
# PreToolUse hook for Bash: blocks pushes to main and commits made on main.
# GitHub branch protection is unavailable on this private free-plan repo,
# so this is the guard that keeps work going through PRs.
# Exit 2 = block the tool call; stderr is shown to Claude.

input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null)
[ -z "$cmd" ] && exit 0

# Only look at commands that run git push or git commit.
if ! printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+(push|commit)([[:space:]]|$)'; then
  exit 0
fi

dir=$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null)
[ -n "$dir" ] && cd "$dir" 2>/dev/null
branch=$(git branch --show-current 2>/dev/null)

block() {
  echo "Blocked by .claude/hooks/block-main-push.sh: $1" >&2
  echo "Work on a claude/<fe|be|infra>-<issue#>-<slug> branch and open a PR (see the superday-workflow skill)." >&2
  exit 2
}

# Check each command of a compound line on its own (split on ; && || | and newlines),
# so allowing one command can never let another through.
while IFS= read -r part; do
  # Remove shell quoting and escapes first, as the shell would: "main", 'main' and m\ain are main.
  part=$(printf '%s' "$part" | tr -d "\"'\\\\")
  printf '%s' "$part" | grep -Eq 'git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+push' || continue
  # Explicit main/master target: "origin main", "HEAD:main", ":main", "refs/heads/main".
  if printf '%s' "$part" | grep -Eq 'push.*([[:space:]]|:|refs/heads/)(main|master)([[:space:]]|$)'; then
    block "pushing to main is not allowed."
  fi
  # Deleting another branch after its PR merged ("git push origin --delete claude/x")
  # is allowed; deleting main is caught above. Any other push is blocked while on main.
  if printf '%s' "$part" | grep -Eq 'push.*[[:space:]](--delete|-d)[[:space:]]'; then
    continue
  fi
  if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
    block "the current branch is $branch; pushing it is not allowed."
  fi
done < <(printf '%s\n' "$cmd" | sed -E 's/(&&|\|\||;|\|)/\n/g')

if printf '%s' "$cmd" | grep -Eq 'git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+commit'; then
  if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
    block "committing directly on $branch is not allowed."
  fi
fi

exit 0
