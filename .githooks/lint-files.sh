#!/usr/bin/env bash
# Lint and format-check the given repo-relative files: ruff and black for backend Python,
# prettier and eslint for frontend files. Used by the pre-commit hook and the Claude Stop hook.
# Exits 1 if a check fails. A missing tool is a warning, not a failure (CI still runs it).
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
status=0

# Select from the arguments directly, so any file name (spaces, quotes, newlines) stays whole.
py=() fe=() js=()
for f in "$@"; do
  [[ $f == backend/*.py ]] && py+=("${f#backend/}")
  [[ $f == frontend/* ]] && fe+=("${f#frontend/}")
done
for f in ${fe[@]+"${fe[@]}"}; do # bash 3.2 (macOS): "${fe[@]}" of an empty array fails under set -u
  [[ $f =~ \.(js|jsx|ts|tsx|mjs|cjs|mts|cts)$ ]] && js+=("$f")
done

if [ ${#py[@]} -gt 0 ]; then
  if command -v uv >/dev/null; then
    (cd backend && uv run --quiet ruff check "${py[@]}" && uv run --quiet black --check --quiet "${py[@]}") || {
      echo "backend lint or format failed. Fix with: cd backend && uv run ruff check --fix . && uv run black ." >&2
      status=1
    }
  else
    echo "uv not found; skipped backend ruff and black (CI still runs them)." >&2
  fi
fi

if [ ${#fe[@]} -gt 0 ]; then
  if [ -x frontend/node_modules/.bin/prettier ] && [ -x frontend/node_modules/.bin/eslint ]; then
    (cd frontend && node_modules/.bin/prettier --check --ignore-unknown "${fe[@]}") || {
      echo "frontend format failed. Fix with: cd frontend && npm run format" >&2
      status=1
    }
    if [ ${#js[@]} -gt 0 ]; then
      (cd frontend && node_modules/.bin/eslint "${js[@]}") || {
        echo "frontend lint failed (eslint above)." >&2
        status=1
      }
    fi
  else
    echo "frontend/node_modules missing; skipped prettier and eslint (run npm ci in frontend/)." >&2
  fi
fi
exit $status
