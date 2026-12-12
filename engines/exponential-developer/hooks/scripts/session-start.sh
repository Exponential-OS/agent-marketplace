#!/bin/sh
. "${CLAUDE_PLUGIN_ROOT}/hooks/scripts/resolve-bun.sh"
if [ -z "$BUN_BIN" ]; then
  printf '%s\n' 'WARNING: Bash shared-checkout isolation protection is OFF: Bun was not found. Install Bun (https://bun.sh), then start a new session.'
fi
