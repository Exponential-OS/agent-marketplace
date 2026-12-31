---
name: playbook-gates
type: design
scope: brand-amplification-engine, one deterministic fail-closed gate per playbook rule
created: 2026-12-28
who: xOS BAE session (Claude Sonnet 5.5)
why: Anand 2026-12-28 4:28 PM PT, "Different skills should encode this and have gates to check for each rule so that it never gets violated."
---

# Playbook rule gates

Source of rules: the ONE playbook, `brand-amplification/PLAYBOOK.md` in the user's workspace (rule ids `R<section>.<n>`).
Coverage is declared in the playbook's "Skill and gate coverage" matrix and enforced by `scripts/check-playbook-coverage.ts`.

## Contract (every gate)
- File: `rules/<slug>/handler.ts` (Bun) + `rules/<slug>/manifest.json` with `playbook_rules: [...]`. Use `lib/gate-kit.ts` (`defineGate`, `F`, helpers). Model: `rules/canon-credential-gate/` and `tests/playbook/canon_credential_gate.test.ts`.
- Tests: `tests/playbook/<slug_with_underscores>.test.ts`. For EVERY rule id the gate declares: at least one test whose name contains that id and that BLOCKs on a violation using `expectBlock(receipt, "R8.1", "code")`; plus one PASS case; plus one fail-closed case (missing required input => BLOCK).
- Fail closed: required evidence missing, unparseable time, unknown enum, empty list where a list is required => finding. Never return PASS because something was absent. No WARN tier.
- Pure functions of the input JSON. Read files only when the input names a path (e.g. `career_home`), and BLOCK when that path is needed and missing. No network. The one allowed side effect is a TCP probe in `action-scope-gate` (injectable for tests).
- Do NOT invent policy. Where the playbook leaves a number open (SLA minutes, "about twice a week"), expose it as an input field with the default in a named constant plus a comment saying it is an interpretation of the playbook wording.
- Receipt = what `evaluate()` returns. Do not change `lib/gate-kit.ts`; add helpers inside your own handler.
- Time: the playbook clock is America/Los_Angeles (`zoned()` in the kit). Tests pass explicit `now` and timestamps and never depend on the wall clock.
- Run `bun test tests/playbook` before reporting. Do not touch files outside your gates' dirs and tests. No source-control operations.

## Gates and their rules

### surface-format-gate: R3.2, R4.3, R5.1, R11.1, R11.2, R11.3
- R3.2 LinkedIn post BODY contains no URL (external links go in comments only). Applies to surface `linkedin`.
- R4.3 A Substack long-form item carries `row` in {"Artificial Intelligence","Blockchain","Signal","Under The Hood"}.
- R5.1 LinkedIn post format: no markdown (`**`, `__`, leading `#`, backticks, `- ` or `* ` bullets); numbered lists use keycap emoji (1️⃣ 2️⃣ ...) not `1.`/`1)`; blank lines between blocks (no run of more than 4 consecutive non-blank lines) but blank-line share of all lines <= 35%; at least one short ALL-CAPS section title line (<= 6 words).
- R11.1 X: text length <= 25000 chars when `x_premium` true (default for @thewhyman), <= 280 otherwise.
- R11.2 X daily plan `{actions:[{type:"reply"|"post", at}]}`: at least one reply at or before the first post of the day.
- R11.3 X main post body has no URL; the link goes in `reply_text`.
Input: `{surface, text, reply_text?, row?, x_premium?, plan?}`.

### mention-coverage-gate: R5.2, R5.3
- R5.2 Every person named in the item appears in `mentions[]` as a REAL mention `{name, slug, entity_resolved:true, handle}` (LinkedIn: resolved entity, never plain `@text`); `handle` must equal the verified handle in `<career_home>/network/people/<slug>.json` (accept keys `handles.<surface>`, `linkedin`, `linkedin_url`, `x`, `twitter`, `threads`, `instagram`); the person's file must exist; a handle in the person's `rejected_handles` BLOCKs (same-name stranger); plain `@Name` text for a named person BLOCKs. `named_people:[{name,slug}]` is the list of people named in the item.
- R5.3 LigoSocial tags only companies: if `tool` = "ligosocial" and a person mention is in the create payload, BLOCK ("add person mentions by editing the live item"); in phase post, `live_mentions_verified:true` with `verified_at` is required once any person is named.
Input: `{surface, text, named_people[], mentions[], career_home, tool?, live_mentions_verified?, verified_at?}`.

### content-card-gate: R5.4, R5.5, R5.6, R12.4, R12.5
- R5.4 A LinkedIn post card carries the FULL post text, word for word (`normText(card_text) === normText(post_text)`); a pull-quote-only card BLOCKs. Each page `{width,height}` must be 1080x1350; more than 1 page => `format` must be "pdf_carousel"; a single page with `overflow:true` BLOCKs. Header shows thewhyman.com. A `visual_review:{reviewer, file_sha256, at}` receipt whose `file_sha256` equals the exact rendered file's `file_sha256` input is required.
- R5.5 Card `template` must be "twm-golden-nugget-B-ink" (alternates "A-paper"/"C-teal-field" only with `template_override_reason`).
- R5.6 Click path: an image-bearing post names a `link_carrier` in {"first_comment","article_card","bio_link"} and a `link_url` on thewhyman.com or a thewhyman.blog essay URL.
- R12.4 The template is style only: card CONTENT is the post text. Report a pull-quote-content card under R12.4 when the template is right but content differs.
- R12.5 Size by platform: linkedin/instagram 1080x1350 default, instagram/threads may be 1080x1080, x is 1200x675. Wrong size for the declared platform BLOCKs.
Input: `{platform, post_text, card_text, template, format, pages:[{width,height,overflow?}], header_text, file_sha256, visual_review, link_carrier, link_url}`.

### visual-identity-gate: R12.1, R12.2, R12.3, R12.6, R12.8
- R12.1 Logo: `logo.path` basename `twm-logo.png`; `logo.sha256` equals `canonical_logo_sha256`; `logo.rendered_width_px` <= 200 (never upscaled).
- R12.2 Every colour in `colors_used[]` is in the palette 3AA7AB 68CFD2 167076 0C262A 14363C FAFCFC 606265 (plus FFFFFF and 000000 for text); anything else BLOCKs (case-insensitive hex, accept with or without `#`).
- R12.3 Fonts used are a subset of {"Inter","Satisfy"}.
- R12.6 Every image shows both `@thewhyman` and `thewhyman.com` in `image_text`; `.blog` anywhere in image_text BLOCKs.
- R12.8 `template_id` must not be an Exponential OS deck template (contains `deck` or `exponential-os`) when `asset_scope` is "personal_brand"; deck templates only for "company_talk".
Input: `{asset_scope, template_id, logo, colors_used, fonts_used, image_text, canonical_logo_sha256}`.

### jury-approval-gate: R2.2, R4.4, R4.5, R4.6, R4.7, R5.8
- R4.5 Jury receipt `jury:{text_sha256, at, stage1:[{family, verdict, router_tier}], tiebreaker?, routers_tried?:[{tier, ok}]}`: passes only when exactly two raw stage-1 judges from two DISTINCT families both PASS; fewer than two lanes, the same family twice, or any non-PASS (a split) BLOCKs; a tiebreaker never rescues a split. Router order: tiers attempted in order free -> paid -> local; a later tier used without an `ok:false` attempt on every earlier tier BLOCKs.
- R4.7 `action.public:true` requires a PASS jury whose `text_sha256` equals sha256 of the exact `action.text`; no jury => BLOCK (any platform).
- R4.4 `fixes:[{before, after, meaning_preserving:boolean, approval?:{by:"anand", at}}]`: a fix with `meaning_preserving:false` and no approval BLOCKs. Deterministic backstop: the multiset of numbers, URLs, @mentions and double-quoted strings in `original_text` must equal that in `fixed_text` unless an approval is present.
- R4.6 Order: `approval.at` later than `jury.at`; `asked_owner_at` earlier than `jury.at` BLOCKs (jury first, then ask).
- R2.2 Substack Notes (`action.surface` "substack_notes") also need `approval:{by:"anand", text_sha256 == sha256(action.text)}`.
- R5.8 Draft review requests need `staging:{platform, ref, media_attached:true, formatting_intact:true}`; `action.delivery:"chat_text"` BLOCKs; X drafts need `staging.approval_card:true`.
Input: `{action:{surface,text,public,delivery?}, jury, fixes?, original_text?, fixed_text?, approval?, asked_owner_at?, staging?}`.

### claim-safety-gate: R4.8, R4.10
- R4.8 Never invent: every number token (digits, %, $ amounts; ignore keycap list numbers) and every double-quoted span in `text` must appear in some `sources[].text` or in `grounded_facts[]`; `sources` and `grounded_facts` both empty while a number or quote is present => BLOCK (fail closed).
- R4.10 IP firewall: terms come from `terms` or `terms_file` (JSON array of strings); missing or empty list => BLOCK `ip-terms-not-loaded` (the list must be supplied by Anand). Any term (case-insensitive, word match) in text BLOCKs. `customer_names[]` or `roadmap_terms[]` present in text need `disclosure_approval:{by:"anand", text_sha256}`.
Input: `{text, sources[], grounded_facts[], terms?, terms_file?, customer_names?, roadmap_terms?, disclosure_approval?}`.

### first-comment-live-receipt-gate: R6.3 (phase post)
After a scheduled post goes live the receipt must show `{post_url, published_at, liked_at, comment_posted_at, comment_url, comment_text_sha256, saved_comment_sha256, brain_log_ref}`. BLOCK if any is missing; if like or comment came more than `max_minutes` (default 15, an interpretation of "automatically") after `published_at`; if `comment_text_sha256` differs from `saved_comment_sha256` (the jury-passed saved text); or if `brain_log_ref` is missing. If now is past published_at + max_minutes and no comment yet => BLOCK `overdue`.

### comment-reply-gate: R7.1, R7.2, R7.4, R7.5, R7.6
- R7.1 `kind:"network_comment"`: `target` must have `influencer:true` OR `communities` including "LinkedIn AI & Tech Community"; comment >= 12 words and no pitch phrases (`check out my`, `DM me`, `book a call`, `link in bio`, `subscribe`, `follow me`).
- R7.2 Text mentioning Gut Hunch must say "coming soon" and contain no URL.
- R7.4 Order: a comment needs `liked_target_at` earlier than `commented_at`; a reply needs `liked_comment_at` earlier than `replied_at`; replies need a PASS `jury` (>=2 families) and an `approval`; SLA: `unreacted_comments:[{id, received_at}]` any older than `react_sla_minutes` (default 30, an interpretation of "right away") BLOCKs on `phase:"post"` sweeps.
- R7.5 If text contains "Go Bears!", `recipient.affiliations` must include Berkeley with `affiliation_evidence`; a verified Berkeley recipient's comment/reply must START with "Go Bears!". "fellow Googler" needs Google employer evidence.
- R7.6 `kind:"hijack"` requires `hijack_gate_receipt:{verdict:"PASS", ref}`.
Input: `{kind, text, target?, recipient?, liked_target_at?, commented_at?, liked_comment_at?, replied_at?, jury?, approval?, unreacted_comments?, hijack_gate_receipt?, react_sla_minutes?}`.

### retired-surface-guard: R7.7
BLOCK any `action` in post|comment|reply|connect whose `source_path` basename is `linkedin-comments.json` or `linkedin-posts.json` when `actor` is not `ligosocialbot`; BLOCK when `modified_paths[]` includes either file and `actor` is not `ligosocialbot`; read-only (`action:"read"`) is allowed; BLOCK a `charter` field naming LINKEDIN-COMMENTS-POSTER as active.

### cadence-gate: R8.1, R8.2, R8.3, R8.4, R8.5, R8.6
Input `{items:[{id, surface, scheduled_at, status, priority_class:"brand_creation"|"series"|"other", depends_on?}], relevance_decisions?:[{item_id, outcome}], pending?:[...], floor?, active_surfaces?, reraise_hours?, now}`.
- R8.1 No LinkedIn item on Sunday (Pacific); Mon-Sat only.
- R8.2 For every Mon-Sat week touched by the schedule, LinkedIn feed posts (status scheduled|published) >= 5 (`floor`, default 5).
- R8.3 X, Substack Notes, Threads and Instagram each have >= 1 item in every week touched (`active_surfaces`, default those four).
- R8.4 Golden hours Tue/Thu 07:00-09:00 PT, preferred 08:00. A `series` item in a golden slot while a `brand_creation` item that week sits outside golden hours BLOCKs; an item scheduled before its `depends_on` dependency BLOCKs (foundational first).
- R8.5 `relevance_decisions` with outcome "drop" or "skip" BLOCK ("sharpen the post, do not skip the slot"); "sharpen"/"ship" are allowed.
- R8.6 `pending:[{id, ask, deadline, default_action, last_raised_at, status, reason?}]`: each needs ask, deadline and default_action; status dropped/cancelled with a reason containing "unavailable" BLOCKs; a pending item past `deadline` whose `last_raised_at` is older than `reraise_hours` (default 24, an interpretation of "re-raise") BLOCKs.

### distribution-warmup-gate: R9.1, R9.2, R9.3, R9.4
- R9.1 WhatsApp warm-up only when `post.value_tier` is "high".
- R9.2 `send_plan.groups` includes EVERY group in `all_groups` with `fits:true`; sends per group in the trailing 7 days (`history`) plus planned <= `max_per_week` (default 2, "about twice"); each send has `approval:{text_sha256 == sha256(text), by:"anand"}` for the exact text.
- R9.3 Text mentioning "LinkedIn AI & Tech Community" must contain an explanatory clause ("is a", "are a", or a parenthetical/appositive of >= 5 words) within 160 chars after the mention.
- R9.4 `pitch_form.reason` must be "timely_news" or "community_prompt"; "scheduled_post" or missing => BLOCK.

### group-post-gate: R10.1, R10.2, R10.3, R10.4, R10.5, R10.6
Input `{post:{mode, reshares_url, text}, hub_post_url, group:{id, roi_tier, audience_tags, geography, moderation_ok}, campaign:{audience_tags, geography, overlapping_campaigns?:[{groups:[ids]}]}, history:[{group_id, at}], picker_snapshot_ids?, registry_ids?, authorization?:{turn_id}, current_turn_id?, override?:{turn_id}, other_group_texts?, forbidden_terms?, action?, now}`.
- R10.1 `mode` "repost_with_thoughts" and `reshares_url` equal `hub_post_url`; standalone BLOCKs.
- R10.2 `picker_snapshot_ids` and `registry_ids` must be equal sets; otherwise BLOCK until reconciled.
- R10.3 BLOCK `pruned_low_roi`; require audience-tag overlap with the campaign; `campaign.geography` "sf_bay" BLOCKs groups in {india, austin, global}; `moderation_ok:false` BLOCKs; overlapping campaigns must share zero groups; if a `selection` list is given it must be ordered tier1_high, tier2_medium, tier3_watch.
- R10.4 7-day cooldown: any `history` entry for the group within 7 days BLOCKs unless `override.turn_id === current_turn_id`.
- R10.5 Group copy: not equal to any `other_group_texts`; line 1 not starting "I am sharing", "I'm sharing", "We are hiring"; 80-130 words (BLOCK outside that range; above 150 is the hard cap code); has a share/tag ask and none of "Repost if", "Comment YES", "Like if"; last sentence is a question; plain text (no markdown); 0 hashtags by default, max 2; no em-dash or en-dash; no `forbidden_terms` (glossary internal product names; missing list => BLOCK).
- R10.6 Posting needs `authorization.turn_id === current_turn_id`; `action:"track"` (read-only) skips this.

### action-scope-gate: R10.7, R10.8, R14.8
- R10.7 Under `standing_approval:"invite_to_follow"` the `action` must be `invite_to_follow_click`; DMs, connection requests, posts, comments and personalized outreach need an explicit per-action `approval`.
- R10.8 `surface:"linkedin"` requires `tool` "chrome-devtools-mcp" (never playwright) and port 9222 up (`port_9222_up`, default probe TCP 127.0.0.1:9222, injectable `probe`); down => BLOCK ("ask the owner to run the launcher"). Phase post: `tab_closed:true` and `background_tab:true`.
- R14.8 Irreversible: action label matching /publish|send to all|republish|resend|notify subscribers|send email/ on an item with `already_published:true` needs `resend_authorization:{by:"anand", turn_id == current_turn_id, action}`; `recipient_type:"human_outside_swarm"` needs `per_message_approval:{text_sha256 == sha256(text), turn_id == current_turn_id}` and `people_file_read:true`; recipient_type "agent" passes.

### ops-receipt-gate: R14.1, R14.2, R14.3, R14.4
- R14.1 `question_key` already in `approvals_ledger` => BLOCK (never re-ask); `decisions.length > 1` BLOCK (one decision at a time); a thumbs-up entry counts as approval.
- R14.2 Action receipt (phase post) `{action, surface, target_url, ts, verified:true, brain_log_ref, route}`, every field required; a `route` that is not the first in the routing order needs `fallback_reason` and `brain_log_ref`.
- R14.3 `routes_tried[]` must follow [composio, linkedin-community-mcp, ligosocial, direct-ligosocial, browser]; using a later route without a recorded failure of every earlier route BLOCKs.
- R14.4 A browser route needs `browser_reason` naming the step the hubs cannot do; with `hubs_available:true` and a browser route and no recorded hub failure => BLOCK.

### flywheel-sync-gate: R5.7, R14.7
- R5.7 `update:{essay_id, version, updated_at}`, `canonical:{version}`, `derived:[{surface, id, synced_version}]`: canonical and every derived LinkedIn, X, Substack Note and scheduled post must equal `update.version`; stale ones BLOCK and are listed.
- R14.7 Flywheel record `{campaign, shipped:[{surface, url, at}], performance, synced_at, event_at, merged_into_playbook?}`: at least one shipped entry, each with surface and url; `performance` present (an object, may carry `pending_until`); `synced_at - event_at <= max_lag_minutes` (default 15, interpretation of "right away"); a record flagged `source:"brand_management_bot_rule"` needs `merged_into_playbook:true`.

### article-shape-gate: R13.1, R13.3
- R13.1 Article text must contain each shape element (regex per element, overridable via `shape_markers`): "6 years at Google" with "L6"; "$40B"; "20+ repos" or "governance layer"; "22-principle" or "Constitutional OS"; "Co-Dialectic"; "Haas EMBA". A missing element BLOCKs and names it. (Playbook register item E flags some of these as stale; the markers are config and the gate applies what the playbook says.)
- R13.3 `calibration:{checklist:{category_thinking, receipts, biographical_shape, held_position, moat_voice, convergence_lede, hallucination_naming, architectural_framing}}` booleans, score >= 6 of 8 else BLOCK; on a weekly sweep (`sweep:true`) `weekly_track3_articles` >= 1.

### flywheel-order-gate: R3.1, R4.2
Input `{state:{site, linkedin_article, linkedin_post, x, substack_notes, reddit, instagram, facebook}: {published_at?}, action:{surface}, required?}`.
- R3.1 Order: site -> linkedin_article -> linkedin_post -> x and substack_notes -> reddit -> instagram -> facebook. Publishing a surface before every earlier REQUIRED surface has `published_at` BLOCKs (default required: site, linkedin_article, linkedin_post; reddit, instagram, facebook only when `required` says so). Recorded timestamps must be non-decreasing in order.
- R4.2 The LinkedIn Article publishes FIRST: a `linkedin_post` action or timestamp before `linkedin_article` BLOCKs under R4.2.
