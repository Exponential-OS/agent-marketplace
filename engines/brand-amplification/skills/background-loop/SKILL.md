---
name: background-loop
description: >
  Three separate background loops that auto-start when this skill loads (SessionStart):
  (1) metrics and learning across LinkedIn, X, Substack, Threads, Instagram, Facebook, Reddit;
  (2) comments: like/support and reply to every comment under jury + owner approval;
  (3) company follow invites: spend the free monthly invite credits of every LinkedIn company page
  the operator administers. Use for "background loop", "collect stats", "unreplied comments",
  "company follow invites", "invite credits".
triggers:
  - background loop
  - unreplied comments
  - collect post stats
  - company follow invites
---

# BAE Background Loops

Autostart: `hooks/hooks.json` SessionStart runs `scripts/background-loop.ts --autostart`. It exits in
milliseconds and detaches one process per DUE loop. Disable all with `BAE_LOOP_DISABLE=1`, one with
`BAE_LOOP_DISABLE_ONLY=comments`. Runs only in a workspace with a `brand-amplification/` folder
(`BAE_WORKSPACE`, default cwd). Run one by hand: `bun scripts/background-loop.ts --loop=<name>`.

Loops 2 and 3 are DRY-RUN unless `BAE_LOOP_LIVE=1`. Live executors (`scripts/loops/live.ts`) route
composio -> linkedin-community -> ligosocial -> browser (last); a capability table skips routes that cannot
do an action (linkedin-community is a read/scrape MCP: no like/reply/invite/credits). Policy: likes/support
auto-run when live; a reply is NEVER sent without owner approval of the exact text.

Reply feeder: Loop 2 drafts unreplied comments (max 10/run), runs a 2-family jury (OpenAI via codex, Google
via agy; a family that errors = fail closed), and queues them as pending-owner-decision in
`pending-owner-decision.md`. Approve with
`bun scripts/loops/drafter.ts --surface linkedin --comment <id> [--text "<edited>"]` (an edit re-runs the jury;
approval binds to the exact text hash). Opt out of drafting: `BAE_LOOP_NO_DRAFT=1`.

Daily background run with no session open: `bun scripts/install-launchd.ts` (dry-run by default; add `--live`
only after the owner confirms the first live write run).

| Loop | Cadence | Output dir `brand-amplification/loop/<name>/` |
|---|---|---|
| `metrics-learning` | 6h per surface | `post-stats.jsonl`; brain: `signals/performance-history.jsonl`, `signals/performance-learnings.json` |
| `comments` | 4h per surface | `comments-seen.jsonl`, `drafts.jsonl`, `pending-owner-decision.{jsonl,md}`, `sent-ledger.jsonl`, `likes-ledger.jsonl` |
| `company-invites` | 24h | `invited-ledger.jsonl`; registry `brand-amplification/linkedin-company-invites.json` |

Every loop also writes `receipts.jsonl`, `failure-metrics.jsonl`, `state/` (own lock, 2h stale).

## Loop 1: metrics-learning (read-only)
Collect per-post metrics, enhance (engagement and engagement_rate), learn per surface which format / pillar /
hook / topic / posting_hour lifts >=1.25x the surface mean (working) or <=0.75x (not_working), min 3 samples,
and write that back to the brain. A collector returning a write action is rejected.

## Loop 2: comments
Like/Support every comment that is not ours, not hostile, not already liked. Reply to every comment, but a reply is
SENT only when: a draft exists, jury passed with >=2 model families, owner approval covers the EXACT text (editing
voids it), every LinkedIn `@[Name]` has a clickable `linkedin.com/in|company` mention (plain `@name` is blocked), and no
duplicate (collected flag, sent ledger, AND a fresh re-read). Everything else is kept as `pending-owner-decision`
with the exact text and re-raised each run, never dropped. Likes also dedupe by ledger + fresh read.

## Loop 3: company-invites
Discovers every administered page at runtime (no hardcoded page), merges into the registry (vanished pages are
marked `not_seen_in_discovery` and never invited), reads each page's FRESH free credits, invites at most that many
(and at most 50/run) from `network/people`, never repeats a person per page. Paid paths (Outbound/seat/paid) are rejected
as `paid_blocked`; route fallback goes composio -> linkedin-community (free) -> ligosocial -> browser.

## Shared hard rules (encoded in code, tested in tests/background_loops.test.ts)
- Receipt per action; no receipt => `HaltError`, the loop stops and records `receipt_mismatch`.
- Failures are structured metrics: what_failed, why, root_cause_category, recurrence.
- xOS-first routing; browser last. People data only in `network/people/`.

Output header when invoked manually: `━━━ Brand Amplification: Background Loops ━━━`
