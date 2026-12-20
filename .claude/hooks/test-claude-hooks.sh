#!/usr/bin/env bash
# Tests for the Stop, format and migration hooks. Run from the repo root: bash .claude/hooks/test-claude-hooks.sh
# Lint tools are stubs that log their calls and exit with $STUB_EXIT, so this checks the wiring.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
tmp=$(mktemp -d)
stubs=$(mktemp -d)
log="$stubs/calls.log"
trap 'rm -rf "$tmp" "$stubs"' EXIT
fail=0

git -C "$tmp" init -q -b main
mkdir -p "$tmp/.githooks" "$tmp/supabase/migrations" "$tmp/backend" "$tmp/frontend/node_modules/.bin"
cp "$repo/.githooks/lint-files.sh" "$tmp/.githooks/"
echo "create table a ();" >"$tmp/supabase/migrations/1_init.sql"
echo '{"scripts":{"typecheck":"exit ${TC_EXIT:-0}"}}' >"$tmp/frontend/package.json"
printf 'node_modules/\n' >"$tmp/.gitignore"
git -C "$tmp" add -A
git -C "$tmp" -c user.name=t -c user.email=t@t commit -qm init
git -C "$tmp" update-ref refs/remotes/origin/main HEAD
git -C "$tmp" checkout -qb feature

for tool in "$stubs/uv" "$tmp/frontend/node_modules/.bin/prettier" \
  "$tmp/frontend/node_modules/.bin/eslint" "$tmp/frontend/node_modules/.bin/tsc"; do
  printf '#!/usr/bin/env bash\necho "%s $*" >>"%s"\nexit "${STUB_EXIT:-0}"\n' "$(basename "$tool")" "$log" >"$tool"
  chmod +x "$tool"
done

# run <hook> <file_path for the JSON input>; sets $got (exit code) and $err (stderr)
run() {
  : >"$log"
  err=$(printf '{"tool_input":{"file_path":"%s"}}' "$2" |
    (cd "$tmp" && CLAUDE_PROJECT_DIR="$tmp" PATH="$stubs:$PATH" bash "$here/$1" 2>&1 >/dev/null))
  got=$?
}
expect() { # <description> <condition>
  if eval "$2"; then echo "ok   $1"; else echo "FAIL $1 (exit $got: $err)"; fail=1; fi
}
reset_tree() { git -C "$tmp" reset -q --hard && git -C "$tmp" clean -qfd -e node_modules && mkdir -p "$tmp/backend"; }

# protect-migrations.sh
run protect-migrations.sh "$tmp/supabase/migrations/1_init.sql"
expect "editing a migration on main is refused" '[ $got = 2 ] && [[ $err == *"add a new migration"* ]]'
run protect-migrations.sh "$tmp/supabase/migrations/2_new.sql"
expect "writing a new migration is allowed" '[ $got = 0 ]'
run protect-migrations.sh "$tmp/backend/app.py"
expect "other files are allowed" '[ $got = 0 ]'
run protect-migrations.sh "$tmp/supabase/./migrations/1_init.sql"
expect "a merged migration spelled with ./ is still refused" '[ $got = 2 ]'
run protect-migrations.sh "$tmp/backend/../supabase/migrations/1_init.sql"
expect "a merged migration spelled with ../ is still refused" '[ $got = 2 ]'

# format-edited-file.sh
echo "x=1" >"$tmp/backend/app.py"
run format-edited-file.sh "$tmp/backend/app.py"
expect "backend python is formatted with black" '[ $got = 0 ] && grep -q "uv run --quiet black --quiet app.py" "$log"'
echo "export {}" >"$tmp/frontend/a.ts"
run format-edited-file.sh "$tmp/frontend/a.ts"
expect "frontend files are formatted with prettier" '[ $got = 0 ] && grep -q "prettier --write --ignore-unknown --log-level warn a.ts" "$log"'
run format-edited-file.sh "/somewhere/else.py"
expect "files outside the repo are left alone" '[ $got = 0 ] && [ ! -s "$log" ]'
export STUB_EXIT=1
run format-edited-file.sh "$tmp/frontend/a.ts"
expect "a formatter failure never blocks" '[ $got = 0 ]'
unset STUB_EXIT
reset_tree

# check-on-stop.sh
run check-on-stop.sh ""
expect "no changes on the branch: nothing runs" '[ $got = 0 ] && [ ! -s "$log" ]'
echo "x=1" >"$tmp/backend/app.py"
run check-on-stop.sh ""
expect "an untracked backend file is linted" '[ $got = 0 ] && grep -q "ruff check app.py" "$log"'
export STUB_EXIT=1
run check-on-stop.sh ""
expect "a lint failure blocks the stop with the reason" '[ $got = 2 ] && [[ $err == *"backend lint or format failed"* ]]'
unset STUB_EXIT
reset_tree
echo "export {}" >"$tmp/frontend/q\"t.ts"
run check-on-stop.sh ""
expect "a file name with a double quote is still linted" '[ $got = 0 ] && grep -q "eslint q\"t.ts" "$log"'
reset_tree
echo "export {}" >"$tmp/frontend/a.ts"
git -C "$tmp" add -A && git -C "$tmp" -c user.name=t -c user.email=t@t commit -qm ts
run check-on-stop.sh ""
expect "a committed frontend change is linted and passes the typecheck" '[ $got = 0 ] && grep -q "eslint a.ts" "$log"'
export TC_EXIT=1
run check-on-stop.sh ""
expect "a typecheck failure blocks the stop" '[ $got = 2 ] && [[ $err == *"typecheck fails"* ]]'
git -C "$tmp" update-ref refs/remotes/origin/main HEAD # a.ts is now on main
git -C "$tmp" rm -q frontend/a.ts
run check-on-stop.sh ""
expect "deleting a TypeScript file that is on main still runs the typecheck" '[ $got = 2 ] && [[ $err == *"typecheck fails"* ]]'
reset_tree
git -C "$tmp" rm -q frontend/a.ts && git -C "$tmp" -c user.name=t -c user.email=t@t commit -qm "drop ts"
git -C "$tmp" update-ref refs/remotes/origin/main HEAD # so the deleted a.ts is not part of the next case
echo "export {}" >"$tmp/frontend/config.mts"
run check-on-stop.sh ""
expect "a .mts file alone is linted and typechecked" '[ $got = 2 ] && [[ $err == *"typecheck fails"* ]] && grep -q "eslint config.mts" "$log"'
git -C "$tmp" add -A && git -C "$tmp" -c user.name=t -c user.email=t@t commit -qm mts
git -C "$tmp" update-ref refs/remotes/origin/main HEAD # config.mts is now on main
git -C "$tmp" mv frontend/config.mts frontend/config.txt
git -C "$tmp" -c user.name=t -c user.email=t@t commit -qm "rename away from TypeScript"
run check-on-stop.sh ""
expect "renaming a TypeScript file to another type still runs the typecheck" '[ $got = 2 ] && [[ $err == *"typecheck fails"* ]]'
unset TC_EXIT

exit $fail
