#!/usr/bin/env bash
# PostToolUse hook for Edit|Write: format the file Claude just changed, with black for backend
# Python and prettier for frontend files. It only formats, and it never blocks.
set -u
root=${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}
f=$(python3 -c 'import json, sys; print(json.load(sys.stdin).get("tool_input", {}).get("file_path", ""))' 2>/dev/null) || exit 0
case "$f" in "$root"/*) rel=${f#"$root"/} ;; *) exit 0 ;; esac
[ -f "$root/$rel" ] || exit 0

case "$rel" in
  backend/*.py)
    command -v uv >/dev/null && (cd "$root/backend" && uv run --quiet black --quiet "${rel#backend/}")
    ;;
  frontend/*)
    prettier="$root/frontend/node_modules/.bin/prettier"
    [ -x "$prettier" ] && (cd "$root/frontend" && "$prettier" --write --ignore-unknown --log-level warn "${rel#frontend/}")
    ;;
esac
exit 0
