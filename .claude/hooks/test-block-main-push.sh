#!/usr/bin/env bash
# Tests for block-main-push.sh. Run from the repo root: bash .claude/hooks/test-block-main-push.sh
set -u
hook="$(cd "$(dirname "$0")" && pwd)/block-main-push.sh"
tmp=$(mktemp -d)
git -C "$tmp" init -q -b main
fail=0
check() { # expected-exit branch command
  git -C "$tmp" checkout -q -B "$2" 2>/dev/null
  printf '{"tool_input":{"command":"%s"},"cwd":"%s"}' "$3" "$tmp" | bash "$hook" >/dev/null 2>&1
  local got=$?
  if [ "$got" = "$1" ]; then echo "ok   [$2] $3"; else echo "FAIL [$2] $3 (exit $got, want $1)"; fail=1; fi
}
check 2 main "git push"
check 2 main "git push origin HEAD:main"
check 2 main "git commit -m x"
check 2 main "git push origin --delete main"
check 2 main "git push origin -d main"
check 0 main "git push origin --delete claude/fe-77-run-fixes"
check 0 main "git status"
check 0 claude/x "git push -u origin claude/x"
check 0 claude/x "git commit -m x"
check 2 claude/x "git push origin main"
# Compound commands: each git command is checked on its own.
check 2 main "git push origin --delete claude/x && git push"
check 2 main "git push origin --delete claude/x; git push origin HEAD"
check 2 main "git push origin -d claude/x || git push -u origin HEAD"
check 2 main "git fetch origin && git push origin --delete claude/x"
check 2 main "git push origin --delete claude/x & git push"
check 2 claude/x "git push origin --delete claude/y && git push origin main"
# Only the exact standalone deletion shape is allowed on main.
check 0 main "git push --force-with-lease=claude/x:66870295d9b6116b44ed955dc05cbd6059a328a4 origin --delete claude/x"
check 2 main "git push --force-with-lease=main:66870295d9b6116b44ed955dc05cbd6059a328a4 origin --delete claude/x"
check 2 main "git push origin -d refs/heads/main"
check 2 main "git push origin --delete claude/x --no-verify"
check 2 main "git push origin --delete 'claude/x'"
check 2 main "git push origin --delete \\\"a;b\\\""
check 2 main "echo git push origin -d claude/x; git push"
# Other git options, and pushes whose destination can't be read, fail closed.
check 2 main "git -c core.x=y push"
check 2 claude/x "git --git-dir=.git push origin HEAD:main"
check 2 claude/x "git push --all origin"
check 2 claude/x "git push --mirror origin"
check 2 claude/x "git push origin refs/heads/*:refs/heads/*"
check 2 claude/x "git push origin \$TARGET"
check 2 claude/x "git push origin HEAD:\`echo main\`"
check 0 claude/x "git -c core.x=y push -u origin claude/x"
check 2 main "git -c user.name=x commit -m y"
# Quoted command words are read as the shell reads them.
check 2 main "\\\"git\\\" \\\"push\\\" origin claude/x"
check 2 claude/x "g'i't pu'sh' origin main"
check 2 main "g'i't commit -m x"
# The destination must be named; otherwise git takes it from upstream or push config.
check 2 claude/x "git push"
check 2 claude/x "git push origin"
check 2 claude/x "git push -q -u origin"
check 0 claude/x "git push -q origin claude/x 2>/dev/null"
check 0 claude/x "git push -q -u origin claude/x 2>&1 | grep -v remote"
check 0 claude/x "git push -o ci.skip origin claude/x"
# Quoting and escapes can't hide main.
check 2 claude/x "git push origin --delete \\\"main\\\""
check 2 claude/x "git push origin --delete 'main'"
check 2 claude/x "git push origin --delete m\\\\ain"
check 2 claude/x "git push origin --delete refs/heads/'main'"
check 0 claude/x "git push origin --delete 'claude/y'"
rm -rf "$tmp"
exit $fail
