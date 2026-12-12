#!/bin/sh
# Optional runtime: preserve Bash usability; SessionStart reports missing protection.
. "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/resolve-bun.sh"
[ -n "$BUN_BIN" ] || exit 0
exec "$BUN_BIN" run "${CLAUDE_PLUGIN_ROOT}/rules/sdlc-worktree-isolation/handler.ts"
