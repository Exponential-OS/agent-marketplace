---
name: flywheel-amplification-module
description: >
  Specialized skill for "squeezing juice from old oranges." Reactivates old campaigns,
  manages cross-linking backward, and executes comment cascades across platforms to
  compound reach and keep past assets alive.
triggers:
  - amplify flywheel
  - squeeze old oranges
  - reactivate old campaigns
  - cross-link backward
---

# Flywheel Amplification Module

## Purpose

Content distribution isn't just about launching new campaigns; it's about compounding the value of past work. This module acts as the "Vortex," revisiting old hubs and spokes to inject new life into them via cross-linking, updates, and comment cascades.

## Capabilities

### 1. Cross-Linking Backward (The 10x Reach Protocol)
When a new campaign launches, this module activates to squeeze more juice from old campaigns:
- **Scan Past Ledgers:** Reads the `campaign-master.md` trackers for the last 3 campaigns.
- **Inject Updates:** Posts a new comment on those old LinkedIn/X/Reddit threads saying, "Follow-up to this — just published [New Link]."
- **Pin Threads:** If on X, adds the new thread as a reply to the master pinned thread.

### 2. Reactivating Engagement
- Identifies old posts that historically had high engagement (via the Analytics Engine).
- Adds an "Update:" or "Pull-quote" comment to those high-signal posts weeks later to bump them back into the algorithmic feed.

### 3. Orchestration Support
This module runs synchronously with the Master Orchestrator. While platform modules push the *new* content, this module handles the *backward integration* of the new content into the historical graph.

<!-- playbook-gates:begin -->
## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)

This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.

| Rule | Gate | Runs |
|---|---|---|
| R5.2 | `mention-coverage-gate` | pre: any post, comment or reply naming a person |
| R7.1 | `comment-reply-gate` | pre: any network comment |
| R7.2 | `comment-reply-gate` | pre: any comment or reply |
| R7.3 | prose only | 'when a reader would want more' is editorial judgment about the reader; the only deterministic part (Gut Hunch wording) is R7.2 |
| R7.4 | `comment-reply-gate` | pre: any comment or reply; post: comment reaction sweep |
| R7.5 | `comment-reply-gate` | pre: any comment or reply |
| R7.6 | `comment-reply-gate` | pre: any hijack comment |
| R15.1 | `follow-loop-gate` | pre: selecting any X follow target |
| R15.2 | `follow-loop-gate` | pre: selecting any X follow target |
<!-- playbook-gates:end -->
