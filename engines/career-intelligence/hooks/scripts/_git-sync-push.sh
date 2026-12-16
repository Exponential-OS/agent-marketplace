#!/usr/bin/env bash
# _git-sync-push.sh — shared resilient push helper for session logger hooks.
#
# Sourced by hook scripts. Exposes:
#   git_sync_push <repo_dir> <branch> <log_file>

set -euo pipefail

git_sync_push() {
    local repo_dir="$1"
    local branch="$2"
    local log_file="$3"

    mkdir -p "$(dirname "$log_file")" 2>/dev/null || true

    if ! git -C "$repo_dir" remote get-url origin >/dev/null 2>&1; then
        echo "[$(date)] git push skipped; no origin remote. Configure origin before retrying." >> "$log_file"
        return 1
    fi

    if git -C "$repo_dir" push -q origin "$branch" 2>> "$log_file"; then
        return 0
    fi

    if ! git -C "$repo_dir" fetch -q origin "$branch" 2>> "$log_file"; then
        echo "[$(date)] fetch for rebase reconcile failed; resolve the Git error above and retry" >> "$log_file"
        return 1
    fi

    local unmerged_report
    if ! unmerged_report=$(git -C "$repo_dir" ls-files -u -z 2>> "$log_file" | {
        first_path=
        previous_path=
        while IFS= read -r -d '' entry; do
            path=${entry#*$'\t'}
            if [ "$path" != "$previous_path" ]; then
                printf '  unmerged path: %q\n' "$path"
                previous_path=$path
            fi
            if [ -z "$first_path" ]; then
                first_path=$path
            fi
        done
        if [ -n "$first_path" ]; then
            printf '  git -C %q --literal-pathspecs checkout %q -- %q\n' \
                "$repo_dir" "origin/$branch" "$first_path"
        fi
    }); then
        echo "[$(date)] could not read the Git index; inspect the Git error above and fix it before retrying" >> "$log_file"
        return 1
    fi
    if [ -n "$unmerged_report" ]; then
        printf '[%s] the index has unmerged entries; rebase --autostash cannot run. To restore the first path from origin, run:\n%s\n' \
            "$(date)" "$unmerged_report" >> "$log_file"
        return 1
    fi

    local git_dir rebase_already_in_progress=0 rebase_stderr rebase_status=0
    if ! git_dir=$(git -C "$repo_dir" rev-parse --absolute-git-dir 2>> "$log_file"); then
        echo "[$(date)] could not locate the Git directory; inspect the Git error above and fix it before retrying" >> "$log_file"
        return 1
    fi
    if [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ]; then
        rebase_already_in_progress=1
    fi

    echo "[$(date)] push rejected; attempting rebase reconcile" >> "$log_file"
    # Capture Git's stderr while keeping its stdout on the caller's stream.
    {
        rebase_stderr=$(git -C "$repo_dir" rebase --autostash -q "origin/$branch" 2>&1 >&3) || rebase_status=$?
    } 3>&1
    if [ -n "$rebase_stderr" ]; then
        printf '%s\n' "$rebase_stderr" >> "$log_file"
    fi
    if [ "$rebase_status" -eq 0 ]; then
        if git -C "$repo_dir" push -q origin "$branch" 2>> "$log_file"; then
            echo "[$(date)] push succeeded after rebase reconcile" >> "$log_file"
            return 0
        fi

        echo "[$(date)] push failed after rebase reconcile; resolve the Git error above and retry the push" >> "$log_file"
        return 1
    fi

    if [ "$rebase_already_in_progress" -eq 0 ] &&
        { [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ]; }; then
        git -C "$repo_dir" rebase --abort 2>> "$log_file" || true
    fi
    local rebase_error=${rebase_stderr##*$'\n'}
    printf '[%s] auto-rebase failed: %s; local commits left intact + unpushed — manual reconcile needed. Resolve the Git error above before retrying.\n' \
        "$(date)" "${rebase_error:-Git produced no stderr}" >> "$log_file"
    return 1
}
