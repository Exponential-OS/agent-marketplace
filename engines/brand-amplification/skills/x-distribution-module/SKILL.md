---
name: x-distribution-module
description: >
  Specialized skill for X (Twitter) distribution. Manages thread structures,
  link penalties, and drives the Spoke to the LinkedIn Juice.
triggers:
  - post to twitter
  - post to x
  - x distribution
---

# X (Twitter) Distribution Module

## Purpose

This skill acts as a Spoke to drive real-time engagement back to the Hub (The Juice) or the Honey Pot (thewhyman.com, the canonical home; Substack is a distribution channel).

## Capabilities

### 1. Thread Mechanics & Algorithmic Rules
- **Link Penalties:** External links suppress reach by ~50%. Put the core value in the main tweet, and place the link to the thewhyman.com essay or the LinkedIn Hub in **Reply 2** (buried to avoid penalty).
- **Images:** Photos boost impressions. Use ONE hybrid brand card at 1080x1350 (landscape 1920x1080 only when landscape is required) on the first tweet (playbook R12.5). Premium account: long posts are allowed and replies get a boost (R11.1, R11.2).
- **Tagging:** Tag relevant accounts strategically in the body to boost signal, but do not spam.
- **Thread Structure:** Main tweet hooks → Reply 1 delivers value → Reply 2 has the link.

### 2. The Vortex
- Cross-link the new thread to the pinned thread on the profile to compound the flywheel.
- Engage in reply-to-reply loops to train the algorithm.

### 3. Record Execution
Update the campaign tracker with the thread URL.

<!-- playbook-gates:begin -->
## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)

This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.

| Rule | Gate | Runs |
|---|---|---|
| R11.1 | `surface-format-gate` | pre: any X post |
| R11.2 | `surface-format-gate` | pre: the day's X plan |
| R11.3 | `surface-format-gate` | pre: any X post |
| R12.9 | `card-typography-gate` | pre: attaching any card; the type spec must equal the platform's fixed spec |
| R12.10 | `card-typography-gate` | pre: attaching any card |
| R12.11 | `card-typography-gate` | pre: attaching any card; reports PROVISIONAL items as pending, never blocks |
| R15.5 | `follow-loop-gate` | pre: any X follow or like |
| R15.6 | `follow-loop-gate` | pre: any unfollow or remove-connection action |
<!-- playbook-gates:end -->
