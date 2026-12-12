#!/bin/sh
# Shared by SessionStart and PreToolUse; first executable absolute path wins.
BUN_BIN=""
for candidate in "${BUN_INSTALL:+${BUN_INSTALL}/bin/bun}" "${HOME:+${HOME}/.bun/bin/bun}" "$(command -v bun 2>/dev/null)" /opt/homebrew/bin/bun /usr/local/bin/bun; do
  case "$candidate" in
    /*) if [ -f "$candidate" ] && [ -x "$candidate" ]; then BUN_BIN="$candidate"; break; fi ;;
  esac
done
