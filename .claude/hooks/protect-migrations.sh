#!/usr/bin/env bash
# PreToolUse hook for Edit|Write: refuse to change a migration that is already on main, because
# it may already be applied to a database. New migrations are fine. CI checks the same thing.
set -u
root=${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}
# normpath folds ./ and ../ so a merged migration can't slip past under another spelling.
f=$(python3 -c 'import json, os, sys; p = json.load(sys.stdin).get("tool_input", {}).get("file_path", ""); print(os.path.normpath(p) if p else "")' 2>/dev/null) || exit 0
case "$f" in "$root"/supabase/migrations/*) rel=${f#"$root"/} ;; *) exit 0 ;; esac

if git -C "$root" cat-file -e "origin/main:$rel" 2>/dev/null; then
  echo "$rel is already on main and may be applied. Don't edit it: add a new migration (npx supabase@3.6.0 migration new <name>)." >&2
  exit 2
fi
exit 0
