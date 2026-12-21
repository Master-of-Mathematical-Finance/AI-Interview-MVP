#!/usr/bin/env bash
# Tests for the pre-commit hook. Run from the repo root: bash .githooks/test-pre-commit.sh
# Lint tools are replaced by stubs, so this checks the hook's wiring, not ruff or eslint themselves.
set -u
hook="$(cd "$(dirname "$0")" && pwd)/pre-commit"
tmp=$(mktemp -d)
stubs=$(mktemp -d)
out="$stubs/hook.out"
trap 'rm -rf "$tmp" "$stubs"' EXIT
# Keep the user's own git config (such as a global excludesFile) out of the fixtures.
export GIT_CONFIG_GLOBAL=/dev/null
git -C "$tmp" init -q -b main
git -C "$tmp" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
mkdir -p "$tmp/frontend/node_modules/.bin" "$tmp/backend"
fail=0

# Stub tools: exit with $STUB_EXIT (0 = lint passes).
for tool in "$stubs/uv" "$tmp/frontend/node_modules/.bin/prettier" "$tmp/frontend/node_modules/.bin/eslint"; do
  printf '#!/usr/bin/env bash\nexit "${STUB_EXIT:-0}"\n' >"$tool"
  chmod +x "$tool"
done

# check <want-exit> <description> <branch> <setup commands...>
check() {
  local want=$1 name=$2 branch=$3
  shift 3
  git -C "$tmp" reset -q --hard # first: it also ends a merge the last case left in progress
  git -C "$tmp" checkout -q -B "$branch"
  # A failed setup step exits 99, so it can't pass for the hook's refusal.
  (cd "$tmp" && { eval "$*" >/dev/null 2>&1 || exit 99; } && PATH="$stubs:$PATH" bash "$hook" >"$out" 2>&1)
  local got=$?
  if [ "$got" = 99 ]; then echo "FAIL $name (setup failed)"; fail=1
  elif [ "$got" = "$want" ]; then echo "ok   $name"
  else echo "FAIL $name (exit $got, want $want)"; fail=1; fi
}
# Setup helpers exit 99 on any failure, so a broken fixture can't pass for the hook's refusal.
must() { "$@" || exit 99; }
commit() { must git -c user.name=t -c user.email=t@t commit -qm "$1"; }
add() { must mkdir -p "$(dirname "$1")"; must printf '%s\n' "$2" >"$1"; must git add "$1"; }

# Built at runtime so this file doesn't trip the hook's own key check.
key="sk-$(printf 'a%.0s' {1..24})"
pem="-----BEGIN OPENSSH PRIVATE""-KEY-----"
pem=${pem/PRIVATE-/PRIVATE }

check 1 "commit on main is refused" main "add notes.md hi"
check 0 "plain commit on a branch passes" claude/x "add notes.md hi"
check 0 "nothing staged passes" claude/x "true"
check 1 "frontend and backend together are refused" claude/x "add frontend/a.md a; add backend/b.md b"
check 0 "frontend alone passes" claude/x "add frontend/a.md a"
check 1 "CLAUDE.md with extra rules is refused" claude/x "add CLAUDE.md '@AGENTS.md
more rules'"
check 0 "CLAUDE.md that only imports AGENTS.md passes" claude/x "add CLAUDE.md @AGENTS.md"
check 1 "CLAUDE.md with the import split across lines is refused" claude/x "add CLAUDE.md '@AGENTS.
md'"
check 1 "deleting frontend and adding backend is refused" claude/x "add frontend/old.md a; commit old; must git rm -q frontend/old.md; add backend/b.md b"
check 1 "renaming frontend to backend is refused" claude/x "add frontend/mv.md same; commit mv; must mkdir -p backend; must git mv frontend/mv.md backend/mv.md"
check 1 "a non-ASCII frontend path with backend is refused" claude/x "add frontend/é.md a; add backend/b.md b"
check 1 "a frontend path with a double quote, with backend, is refused" claude/x "add 'frontend/a\"b.md' a; add backend/b.md b"
check 0 "an infra path with a newline and 'backend/' inside it is not a backend change" claude/x "add frontend/a.md a; add \"notes
backend/info.md\" b"
check 1 "a backend file with a newline in its name is still linted" claude/x "export STUB_EXIT=1; add \"backend/app
broken.py\" x=1"
check 1 "a frontend path with a double quote is still linted" claude/x "export STUB_EXIT=1; add 'frontend/q\"t.ts' 'export {}'"
check 1 ".env is refused" claude/x "add backend/.env X=1"
check 1 ".env.local is refused" claude/x "add frontend/.env.local X=1"
check 0 ".env.example passes" claude/x "add backend/.env.example X="
check 1 "an API key in a staged line is refused" claude/x "add backend/k.md 'key=$key'"
check 1 "a private key is refused" claude/x "add id.pem '$pem'"
check 0 "backend python passes when ruff and black pass" claude/x "add backend/app.py x=1"
check 1 "backend python fails when lint fails" claude/x "export STUB_EXIT=1; add backend/app.py x=1"
check 0 "frontend ts passes when prettier and eslint pass" claude/x "add frontend/a.ts 'export {}'"
check 1 "frontend ts fails when lint fails" claude/x "export STUB_EXIT=1; add frontend/a.ts 'export {}'"
check 1 "a partly staged file that gets linted is refused" claude/x "add frontend/p.ts 'export {}'; echo more >>frontend/p.ts"
if grep -q -- "--keep-index" "$out"; then echo "ok   the refusal says how to commit only the staged part"; else echo "FAIL refusal gives no way forward"; fail=1; fi
check 0 "a partly staged file that isn't linted passes" claude/x "add notes.md a; echo more >>notes.md"
check 1 "a symlink replaced by a TypeScript file is linted" claude/x "must ln -s elsewhere frontend/t.ts; must git add frontend/t.ts; commit link; must rm frontend/t.ts; export STUB_EXIT=1; add frontend/t.ts 'export {}'"

# A merge in progress (MERGE_HEAD exists) of a "main" that gained both sides since the branch forked.
merge_both() {
  must git checkout -q -B upstream
  add frontend/up.md a; commit "frontend PR"
  add backend/up.md b; commit "backend PR"
  must git checkout -q claude/x
  add "$1" own; commit "own change"
  must git -c user.name=t -c user.email=t@t merge -q --no-commit --no-ff upstream
  must git rev-parse -q --verify MERGE_HEAD
}
check 0 "merging a main that gained both sides passes on a one-side branch" claude/x "merge_both backend/own1.md"
check 1 "a merge that leaves the branch with both sides is refused" claude/x "merge_both backend/own2.md; add frontend/own2.md a"
check 1 "a normal commit with both sides is still refused after a merge" claude/x "merge_both backend/own3.md; commit merge; add frontend/n.md a; add backend/n.md b"

exit $fail
