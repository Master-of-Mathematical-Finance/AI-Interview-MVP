#!/usr/bin/env bash
# PreToolUse hook for Bash: blocks pushes to main and commits made on main.
# GitHub branch protection is unavailable on this private free-plan repo,
# so this is the guard that keeps work going through PRs. It is a local guard
# for the agent's own commands and fails closed when it can't tell what a push does.
# Exit 2 = block the tool call; stderr is shown to Claude.

input=$(cat)
cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null)
[ -z "$cmd" ] && exit 0

# Shell quoting and escapes removed, as the shell would: "main", 'main', m\ain and g'i't
# all read as the plain word. Every check except the strict deletion rule uses this.
norm=$(printf '%s' "$cmd" | tr -d "\"'\\\\")

# Only look at commands that run git push or git commit.
if ! printf '%s' "$norm" | grep -Eq '(^|[;&|[:space:]])git([[:space:]].*)?[[:space:]](push|commit)([[:space:]]|$)'; then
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

# Deleting a merged branch is allowed, even while on main, but only as one standalone
# command of exactly this shape (no quotes, no other commands, a plain branch name):
#   git push [--force-with-lease=<branch>:<sha>] origin --delete <branch>
# Anything else that is or contains a push goes through the checks below, which fail closed.
safe_delete='^[[:space:]]*git[[:space:]]+push([[:space:]]+--force-with-lease=[A-Za-z0-9._/-]+:[0-9a-f]{40})?[[:space:]]+origin[[:space:]]+(--delete|-d)[[:space:]]+[A-Za-z0-9._/-]+[[:space:]]*$'
if [[ "$cmd" != *$'\n'* ]] && printf '%s' "$cmd" | grep -Eq "$safe_delete"; then
  target=$(printf '%s' "$cmd" | awk '{print $NF}')
  lease_ref=$(printf '%s' "$cmd" | sed -nE 's/.*--force-with-lease=([^:]+):.*/\1/p')
  for ref in "$target" "$lease_ref"; do
    if printf '%s' "$ref" | grep -Eq '(^|/)(main|master)$'; then
      block "deleting main is not allowed."
    fi
  done
  exit 0
fi

# Check each command of a compound line on its own (split on ; & && || | and newlines).
while IFS= read -r part; do
  # Any git invocation with "push" in it, whatever global options come first (-C, -c, --git-dir...).
  printf '%s' "$part" | grep -Eq '(^|[[:space:]])git([[:space:]].*)?[[:space:]]push([[:space:]]|$)' || continue
  # Pushes whose destination can't be read from the text could update main: refuse them.
  if printf '%s' "$part" | grep -Eq -- '--all|--mirror|\*|\$|`'; then
    block "this push's destination can't be checked (--all, --mirror, wildcards or variables); name the branch."
  fi
  # Explicit main/master target: "origin main", "HEAD:main", ":main", "refs/heads/main".
  if printf '%s' "$part" | grep -Eq 'push.*([[:space:]]|:|refs/heads/)(main|master)([[:space:]]|$)'; then
    block "pushing to main is not allowed."
  fi
  # Name the remote and the branch: without them git takes the destination from config.
  read -ra words <<< "$part"
  seen_push=0; skip=0; args=0
  for w in "${words[@]}"; do
    if [ "$seen_push" = 0 ]; then [ "$w" = push ] && seen_push=1; continue; fi
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$w" in
      -o|--push-option|--repo|--receive-pack|--exec) skip=1 ;;
      -*|[0-9]\>*|\>*|[0-9]) ;;  # options, and redirections such as 2>&1 or 2>/dev/null
      *) args=$((args + 1)) ;;
    esac
  done
  if [ "$args" -lt 2 ]; then
    block "name the remote and the branch: git push origin <branch>."
  fi
  # Any other push is blocked while on main.
  if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
    block "the current branch is $branch; pushing it is not allowed."
  fi
done < <(printf '%s\n' "$norm" | sed -E 's/(&&|\|\||;|\||&)/\n/g')

if printf '%s' "$norm" | grep -Eq '(^|[;&|[:space:]])git([[:space:]].*)?[[:space:]]commit([[:space:]]|$)'; then
  if [ "$branch" = "main" ] || [ "$branch" = "master" ]; then
    block "committing directly on $branch is not allowed."
  fi
fi

exit 0
