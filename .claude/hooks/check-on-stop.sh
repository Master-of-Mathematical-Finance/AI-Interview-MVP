#!/usr/bin/env bash
# Stop hook: before Claude ends a turn, lint the files this branch changed (against origin/main,
# committed or not) and typecheck the frontend if TypeScript changed. Exit 2 sends the errors
# back to Claude, which keeps working until they pass.
set -u
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0
base=$(git merge-base HEAD origin/main 2>/dev/null) || exit 0

# NUL-delimited, so Git never quotes a path. `changed` keeps deletions (they decide whether to
# typecheck); `files` holds only the ones that still exist, for lint. --no-renames lists both
# sides of a rename, so renaming x.ts to x.txt still typechecks.
# A read loop, not mapfile: this also runs on macOS's bash 3.2.
changed=()
while IFS= read -r -d '' f; do changed+=("$f"); done < <({ git diff --no-renames --name-only -z "$base"; git ls-files -z --others --exclude-standard; } | sort -zu)
[ ${#changed[@]} -eq 0 ] && exit 0
files=() ts=0
for f in "${changed[@]}"; do
  [ -f "$f" ] && files+=("$f")
  [[ $f == frontend/* && $f =~ \.(ts|tsx|mts|cts)$ ]] && ts=1
done

if [ ${#files[@]} -gt 0 ] && ! out=$(bash .githooks/lint-files.sh "${files[@]}" 2>&1); then
  printf 'Lint or format checks fail on files this branch changed:\n%s\n' "$out" >&2
  exit 2
fi

if [ $ts = 1 ] && [ -x frontend/node_modules/.bin/tsc ]; then
  if ! out=$(cd frontend && npm run -s typecheck 2>&1); then
    printf 'Frontend typecheck fails:\n%s\n' "$out" >&2
    exit 2
  fi
fi
exit 0
