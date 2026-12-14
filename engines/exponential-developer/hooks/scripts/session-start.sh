#!/bin/sh
. "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/resolve-bun.sh"
if [ -z "$BUN_BIN" ]; then
  printf '%s\n' 'WARNING: Bash shared-checkout isolation protection is OFF: Bun was not found. Install Bun (https://bun.sh), then start a new session.'
  exit 0
fi

# XOS-478: Bun being present only means the gate RUNS. Report what it actually defends.
# The shipped default resolved to a path with no .git on the machine this was built on, so
# the gate returned {} for every command while reading as active in hooks.json and passing
# its own tests. "Protection is ON" and "protection covers something" are different claims
# and only one of them was ever being made.
"$BUN_BIN" run "${CLAUDE_PLUGIN_ROOT}/rules/sdlc-worktree-isolation/handler.ts" --report 2>/dev/null || true
