---
name: linkedin-distribution-module
description: >
  Specialized skill for mastering LinkedIn distribution. Encapsulates LinkedIn's
  algorithmic rules, manages Groups, and ensures optimal Comment Cascade execution.
triggers:
  - post to linkedin
  - linkedin distribution
  - linkedin campaign
---

# LinkedIn Distribution Module

## Purpose

This skill specializes in LinkedIn content distribution. It encapsulates the "invisible" algorithmic rules of the platform to maximize organic reach and prevent spam or penalties. 

## Output Format

Always start your response with:
```
━━━ Brand Amplification: LinkedIn Distribution Module ━━━
```

## Comment Hijack Gates (MANDATORY for hijack-style comments)

A "hijack" = posting a substantive comment on an influencer post to drive traffic to your hub.
Two gates fire before any hijack comment is posted.

### Gate A — Target scoring (run first, before writing the comment)

```bash
python3 "$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/skills/social-distribution-engine/detect.py 2>/dev/null | tail -1)" '{
  "platform": "linkedin",
  "author_followers": <int or omit if unknown>,
  "post_age_hours": <float>,
  "post_likes": <int>,
  "post_comments": <int>,
  "post_reposts": <int>,
  "topic_relevance": <0-3: 3=direct AI/work/agents match, 2=adjacent, 1=tangential, 0=unrelated>,
  "has_prior_engagement": <true if author has engaged with your content>,
  "post_velocity": "fast|normal|slow"
}'
```

Exit 0 = HIJACK or MONITOR (proceed to write the comment).
Exit 1 = SKIP (don't write — surface the score and reason to the user).

### Gate B — Comment quality + dedup (run before posting)

```bash
python3 "$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/comment-hijack-gate/HOW.py 2>/dev/null | tail -1)" '{
  "platform": "linkedin",
  "target_post_url": "<URL>",
  "target_post_age_hours": <float>,
  "comment_text": "<full comment including hub URL>",
  "hub_url": "<hub post URL>",
  "previously_commented_urls": ["<URL>", ...]
}'
```

Exit 0 = PASS (post the comment). Exit 1 = BLOCK (do not post — surface remediation).

Gate B checks: hub_url present in comment, freshness (≤72h for LinkedIn), dedup, and LLM standalone_value judge.

**Playbook:** `$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/skills/social-distribution-engine/hijack-playbook.md 2>/dev/null | tail -1)`

## Capabilities

### 1. Execute Algorithmic Posting
When distributing to LinkedIn:
- **No Link Penalties:** Never place links in the main text of the post. Always place the link to the hub (e.g., Substack) in the first comment.
- **Hub vs. Spoke:** If LinkedIn is a spoke, apply the "Comment Cascade" protocol. Ensure the first comment links back to the canonical Hub Post.
- **Gap Timing:** Enforce a minimum 15-minute gap between LinkedIn spokes to avoid cross-post penalties.
- **Asset Attachment:** Use correct visual assets based on the campaign specs (e.g., 1200x627 for short posts, no images for comment cascades).

- **Scheduled first comment (HARD GATE):** before scheduling any feed post, run `linkedin-scheduled-first-comment-48h` (see social-distribution-engine -> "Scheduled First-Comment Gate"). The first comment must be saved and jury-passed on its exact text >=48h before publish; otherwise do not schedule, and never write that a first comment "will go up" in a brief.

### 2. Group Management & Posting

For full LinkedIn Groups discovery + distribution, use the `linkedin-groups-distribution-module` skill.

Summary of groups rules enforced by that skill:
- Check `brain.read("brand-amplification/campaigns/social-channel-directory.md")` for approved LinkedIn Groups.
- 7-day cooldown per group (enforced by `linkedin-groups-dedup` gate).
- Max 3 groups per campaign. Max 150 words per group post. Open with question — not declaration.
- Dedup gate fires before every group post:

```bash
python3 "$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/linkedin-groups-dedup/HOW.py 2>/dev/null | tail -1)" \
  '{"group_url": "<URL>"}'
```

Exit 0 = PASS. Exit 1 = BLOCK (with next available date).

- **Rule:** If a group historically yields 0 engagement, do NOT post. Escalate to the Analytics Engine for pruning.

### 3. Record Execution
After posting, immediately update the campaign tracker (e.g., `[campaign-name]-distribution-stats.md`) with the exact time, URL, and status.

## Lessons Repository
Record the outcome in the **campaign lesson store**, not in a prose file:
`lesson_store.record_asset(..., surface="linkedin")` from the
social-distribution-engine skill. Record `effort` too -- the goal is reallocating hours, and you
cannot reallocate time you never wrote down.

The store is `$BAE_LESSON_STORE`, defaulting to
`$CLAUDE_PLUGIN_DATA/campaign-lessons.jsonl` (`~/.career-os-state/` when unset).

Why not a markdown lessons file: `linkedin_post_lint.py` documents the audit that
settled this. Of 13 lessons written to prose docs, 1 became something that
actually ran. A note only helps if someone remembers to read it; a row in the
store reaches the next campaign's digest whether anyone remembers or not.

<!-- playbook-gates:begin -->
## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)

This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.

| Rule | Gate | Runs |
|---|---|---|
| R1.5 | `canon-credential-gate` | pre: any draft text |
| R1.6 | `canon-credential-gate` | pre: any named person; also scans for a forbidden handles store |
| R3.2 | `surface-format-gate` | pre: any LinkedIn post |
| R3.3 | `linkedin-scheduled-first-comment-48h` | pre: scheduling any LinkedIn post |
| R5.1 | `surface-format-gate` | pre: any LinkedIn post |
| R5.2 | `mention-coverage-gate` | pre: any post, comment or reply naming a person |
| R5.3 | `mention-coverage-gate` | pre: LigoSocial create; post: live mention verification |
| R5.4 | `content-card-gate` | pre: attaching a card; post: visual review of the rendered file |
| R5.9 | `content-card-gate` | pre: attaching more than one page; carousel only for a long article, summary card first, at most 11 pages |
| R6.1 | `linkedin-scheduled-first-comment-48h` | pre: scheduling any LinkedIn post |
| R6.2 | `linkedin-scheduled-first-comment-48h` | pre: any brief or status report |
| R6.3 | `first-comment-live-receipt-gate` | post: every live LinkedIn post |
| R8.4 | `cadence-gate` | pre: assigning a slot |
| R10.8 | `action-scope-gate` | pre: any LinkedIn browser step; post: tab closed |
| R12.9 | `card-typography-gate` | pre: attaching any card; the type spec must equal the platform's fixed spec |
| R12.10 | `card-typography-gate` | pre: attaching any card |
| R12.11 | `card-typography-gate` | pre: attaching any card; reports PROVISIONAL items as pending, never blocks |
| R12.12 | `card-typography-gate` | pre: attaching any card; post: no auto-shrink, cut, reword or split |
| R12.13 | `card-typography-gate` | pre: any change to a scheduled post's image |
| R12.14 | `card-typography-gate` | pre: attaching any card |
| R15.3 | `follow-loop-gate` | pre: any LinkedIn action from the retired engager loop (always BLOCK); separate campaigns pass only when declared |
| R15.4 | `follow-loop-gate` | pre: any separate LinkedIn invite (cross-campaign cap, spacing, stop on warning) |
| R15.6 | `follow-loop-gate` | pre: any unfollow or remove-connection action |
<!-- playbook-gates:end -->
