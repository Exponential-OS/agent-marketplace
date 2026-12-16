#!/usr/bin/env bash
# Migration v2.0.0 -> v2.0.1 — no data change; stamp only.
# 2.0.1 fixes what the git sync hook SAYS when it fails (XOS-562). No on-disk
# layout, schema or path changed, so there is nothing to move or rewrite. The
# migration exists because the graph requires one successor per version, and a
# no-op that stamps is honest where a missing edge would silently strand 2.0.0.
# One successor per version. Idempotent; runtime state stays plugin-owned.
set -euo pipefail

WORKSPACE_ROOT="${1:-$PWD}"
STATE_DIR="${CLAUDE_PLUGIN_DATA:-$HOME/.career-os-state}"

if [ ! -d "$WORKSPACE_ROOT/career-intelligence/projects/job-search" ]; then
  echo "ERROR: missing $WORKSPACE_ROOT/career-intelligence/projects/job-search/. Fix: run from your workspace root or restore career-intelligence/projects/job-search/ there before upgrading." >&2
  exit 1
fi
mkdir -p "$STATE_DIR"
echo "2.0.1" > "$STATE_DIR/version"
echo "[v2.0.0-to-v2.0.1] complete — no data moved; version stamped 2.0.1." >&2
exit 0
