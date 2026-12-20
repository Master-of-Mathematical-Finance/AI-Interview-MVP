#!/usr/bin/env bash
# Stop hook: before Claude ends a turn, lint the files this branch changed (against origin/main,
# committed or not) and typecheck the frontend if TypeScript changed. Exit 2 sends the errors
# back to Claude, which keeps working until they pass.
set -u
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0
base=$(git merge-base HEAD origin/main 2>/dev/null) || exit 0

# NUL-delimited, so Git never quotes a path.
mapfile -d '' -t files < <({ git diff --name-only -z "$base"; git ls-files -z --others --exclude-standard; } |
  sort -zu | while IFS= read -r -d '' f; do [ -f "$f" ] && printf '%s\0' "$f"; done)
[ ${#files[@]} -eq 0 ] && exit 0

if ! out=$(bash .githooks/lint-files.sh "${files[@]}" 2>&1); then
  printf 'Lint or format checks fail on files this branch changed:\n%s\n' "$out" >&2
  exit 2
fi

if printf '%s\n' "${files[@]}" | grep -qE '^frontend/.*\.(ts|tsx)$' && [ -x frontend/node_modules/.bin/tsc ]; then
  if ! out=$(cd frontend && npm run -s typecheck 2>&1); then
    printf 'Frontend typecheck fails:\n%s\n' "$out" >&2
    exit 2
  fi
fi
exit 0
