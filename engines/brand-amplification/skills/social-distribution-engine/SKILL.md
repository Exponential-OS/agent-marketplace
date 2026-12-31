---
name: social-distribution-engine
description: >
  The orchestrator for xOS content distribution. Coordinates platform-specific modules,
  enforces The Scraping Invariant (protecting human trust), and ensures campaign
  spokes are distributed according to the Kinetic Learning loop.
triggers:
  - distribute campaign
  - run social distribution
  - post campaign
  - trigger distribution
---

# Brand Amplification Engine — Master Orchestrator

## Purpose

The Brand Amplification Engine is the ultimate distribution and kinetic learning hub for xOS. It orchestrates content distribution across multiple platforms, adhering strictly to **The Scraping Invariant**: protecting human trust by recognizing that internet publishing is permanent. It prevents spam by parking low-confidence content and escalating to the human.

## Why BAE — What Vanilla Claude Cowork Cannot Do

Most users capture ~10% of Claude's capability by treating it as a chatbot. BAE closes that gap with machine-enforced structure:

| Capability | Claude Cowork | BAE |
|---|---|---|
| **Cross-session memory** | ❌ No memory between sessions | ✅ Git-versioned brain — brand voice, audience, handles, campaign history persist forever across every session |
| **Distribution enforcement** | ❌ Guidelines the user must remember | ✅ 10-gate preflight CI blocks distribution until all best practices are met |
| **Invisible signal CTAs** | ❌ Not checked | ✅ Gate 10 BLOCKs if missing bookmark ask, Instagram save prompt, DM-share prompt, mid-content Substack forward |
| **Timing optimization** | ❌ Not checked | ✅ Gate 8 warns when scheduled outside platform golden windows |
| **Platform-native routing** | ❌ User must remember rules | ✅ Estate model enforces hub-spoke routing, Post Hub tension, link-in-comment discipline |
| **Cross-session brand voice** | ❌ Re-explained each session | ✅ professional-brand.md auto-loaded — every draft starts on-voice |

**The cross-session memory gap specifically:** Claude Cowork lists "no cross-session memory" as its #1 limitation. BAE solves this at the infrastructure level — your brand voice, platform handles, campaign history, and audience context are git-versioned and auto-loaded at session start. You never re-explain who you are.

## Output Format

Always start your response with:
```
━━━ Brand Amplification: Brand Amplification Engine ━━━
```

## Capabilities

### 1. Dynamic Campaign Orchestration (The Flywheel Coordinator)
**Triggers:** "distribute campaign [name]", "post campaign"

When a campaign is ready for distribution, the Engine acts as a Master Coordinator:
1. **Load User Configuration:** Read `brain.read("brand-amplification/PLAYBOOK.md")` to understand *their* unique topology.
   - Which platform is configured as their **Honey Pot** (source of truth/conversion)?
   - Which platform acts as **The Juice** (primary engagement hub)?
   - Which platforms are **The Spokes** (traffic drivers)?
2. **Read Campaign Context:** Locate the campaign master file to understand the assets and copy.
3. **Evaluate Invariants:** Check if confidence is > 80% and if assets are reviewed. If not, **PARK IT** and escalate.
4. **Execute the Customized Flywheel:** 
   - Dynamically prompt the correct platform modules based on the user's defined roles.
   - *Example:* If the user's Honey Pot is Substack and Juice is LinkedIn, trigger `substack-distribution-module` first, then `linkedin-distribution-module`. If another user uses YouTube as the Honey Pot and X as the Juice, adapt the orchestration order accordingly.
   - **The Vortex:** Instruct the selected spoke modules to execute cross-linking and comment cascades to amplify the signal based on the user's specific platform mix.
   - **Squeezing Old Oranges (Amplification Sweep):** Invoke the `flywheel-amplification-module` to cross-link the new campaign backward into the last 3 historical campaigns, bumping old hubs and spokes with new comments to reactivate the algorithm.
5. **Update Ledger:** Maintain the campaign tracking ledger to record execution status.

### 2. Safeguarding Human Trust (Scraping Invariant)
Before distributing to *any* channel, check the Global Channel Value Directory via `brain.read("brand-amplification/campaigns/social-channel-directory.md")` (Analytics Engine owns writes to this file).
- If a channel is marked ⚠️ BANNED or Low ROI, **skip it**.
- If a post's quality is questionable or seems promotional for strict channels, escalate to the user before publishing.

## Step 0 — Context Pre-Flight (MANDATORY before any content generation)

**Origin:** 2026-05-05 — users cold-open with content requests (e.g., "write a LinkedIn post about my AI Fund panel") without prior session context load. The agent drafts without brand voice, IP firewall, or campaign context. The draft is generic at best, violates IP constraints at worst.

**Rule:** Before writing a single word of content, confirm the following files are loaded this session. If any are missing, read them silently NOW via `brain.read()`:

| File | brain.read() path | What it provides | Fallback if missing |
|---|---|---|---|
| `professional-brand.md` | `brain.read("brand-amplification/identity/professional-brand.md")` | Brand voice, tone, positioning, narrative pillars | Emit `⚠️ brand context missing — draft may be off-voice` and proceed |
| `handles.md` | `brain.read("identity/handles.md")` | Active platform handles, CTA destinations | Proceed, but omit handle-specific CTAs |
| `content-flywheel.md` | `brain.read("brand-amplification/PLAYBOOK.md")` — IP Firewall section | Terms that must NEVER appear in published content | **BLOCK** — cannot draft without IP firewall loaded |
| Campaign package (if distributing existing campaign) | `brain.read("brand-amplification/campaigns/initiatives/<initiative-slug>/campaigns/<campaign-slug>/campaign.json")` | Assets, platform copy, surface coverage matrix | Required for distribution mode; not required for fresh-draft mode |

**Context load is silent** — do not narrate "loading brand context…" to the user. Just load, then draft.

**Litmus test:** "Before I wrote the first word, did I read professional-brand.md AND the IP Firewall? If no — stop, load them, restart."

---

## Campaign Pre-Flight Gate (MANDATORY — runs BEFORE Per-Content Gates)

**Run once per campaign before distributing any component.**
Exit 0 = ALL PASS. Exit 1 = BLOCK (fix and re-run). Exit 2 = WARN (review before distributing).

```bash
python3 "$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/skills/social-distribution-engine/validate-campaign-preflight.py 2>/dev/null | tail -1)" \
  /path/to/campaign.json
```

This meta-harness runs 10 gates in sequence:
- **Planning:** campaign-schema-validator, channel-status-check, surface-coverage-check
- **Content:** content-url-resolution-check (blocks on unresolved `[TOKEN]` placeholders)
- **Pre-Dist:** flywheel-sequence-guard (Estate publish order), visual-asset-review-check, image-brand-completeness-gate (every image has brand signature + substantive SVG visual), golden-hour-scheduling-check (advisory — warns if scheduled_at timestamps fall outside platform golden windows: LinkedIn 07:30–09:00/11:30–13:00/17:00–18:30, X 08:00–10:00/12:00–13:00/17:00–18:00, Instagram 06:00–09:00/11:00–13:00/19:00–21:00, Substack 06:00–10:00; default timezone America/Los_Angeles)
- **Semantic:** campaign-estate-quality-check (LLM judge — Estate model packaging: hub-spoke routing, Post Hub hook discipline, Article Substack CTA, platform-native copy, comment cascade strategy)
- **Semantic:** flywheel-cta-quality-check (LLM judge — CTA strength + platform-appropriateness: Substack share specificity + mid-content forward, Article CTA placement, Post Hub tension, X link-in-reply/bookmark ask/profile-click hook, Reddit link-in-comment, Instagram bio-link/save prompt/DM-share prompt, Facebook share ask, comment cascade 2+ topic-specific keywords)

**Must PASS before proceeding to per-content gates below.**

---

## Draft Handoff Gate (MANDATORY — runs BEFORE presenting any LinkedIn copy to the user)

**Origin:** 2026-05-14 — posts were drafted directly in conversation, bypassing BAE gates entirely. Gate 1 (structural) and hashtag selection only fired at "pre-publication" — by then the user had already seen and sometimes posted malformatted, hashtag-free copy. Root cause: two failures — (1) BAE workflow bypassed at draft time, (2) even when Gate 1 ran, `hashtag_count == 0` was WARN not BLOCK.

**Rule:** Before handing ANY LinkedIn post copy to the user, this agent MUST:

### Step A — Auto-select hashtags (MANDATORY, no exceptions)

Read the hashtag bank from `platforms.json` `_hashtag_banks.linkedin_post`. Apply hashtags in priority order **as declared in `slot_fill_order`** within that JSON key. Priority criteria (in descending precedence): brand alignment first → campaign relevance second → topic specificity third → reach/highway last. Fill up to `hashtag_max: 5`. Any tier defined in the hashtag bank is valid if it satisfies the relevance criterion for its declared priority level — including tiers not yet named here (e.g., event tags, partner tags, trending tags).

Append selected hashtags at the **end** of the post body (never in the body). Platform rule: hashtags in body on LinkedIn are penalized — append only.

**Group posts use `--platform linkedin_group`, never `linkedin_post` (XOS-240).**
Groups are a different surface. `linkedin_post` sets `links_in_body: false`, which
is a **feed-algorithm** rule — the feed suppresses body links, so they belong in
the first comment. Groups do not suppress body links, and a group post without its
link has no purpose. Validating a group post as `linkedin_post` FAILs it for a
non-reason, and a gate that is wrong trains agents to override gates by reflex,
which is worse than no gate. Groups reuse the `_hashtag_banks.linkedin_post` bank;
there is no separate group bank.

**No hashtag count can be zero.** A LinkedIn post with 0 hashtags is a Gate 1 WARN that must be fixed before handoff. Minimum 3 (brand + 1 niche + 1 highway).

### Step B — Run Gate 1 inline before handoff

Run `post_validator.py` against the draft. If result is `fail`: fix all violations, re-run, then present fixed copy. If result is `warn`: surface the warnings as a footnote under the copy so the user can make an informed decision — but present the copy anyway. Never silently skip this step.

```bash
python3 "$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/skills/social-distribution-engine/post_validator.py 2>/dev/null | tail -1)" \
  --platform linkedin_post \
  --text "<post body including appended hashtags>"
```

**Litmus test:** "Before I handed this LinkedIn copy to the user — did I auto-select hashtags AND run Gate 1? If no to either — I handed over untested copy."

### Step C — The gate now leaves evidence, and publishing checks it (XOS-249)

This gate used to be prose only. On 2026-08-16 an agent produced LinkedIn copy
without running it and **nothing noticed** — three defects that day (XOS-240,
XOS-244, XOS-248) all trace to the pipeline being bypassed invisibly. A skill
that must be remembered is a document, not a pipeline.

So Step B is now self-recording:

- `post_validator.py` writes every run to a ledger (`gate_ledger.py`), keyed by a
  **sha256 of the exact copy it validated**. You do not invoke this; running the
  validator is what records it.
- A **PreToolUse hook** (`hooks/scripts/preflight-draft-handoff-evidence.py`) runs
  before `LINKEDIN_CREATE_LINKED_IN_POST`, `LINKEDIN_CREATE_ARTICLE_OR_URL_SHARE`
  and `REDDIT_CREATE_REDDIT_POST`. It hashes the copy being published and **denies
  the call when there is no matching validation record**, naming the exact
  command to run.

**What this means for you in practice:** validate the copy you are *actually*
going to publish, hashtags appended, exactly as it will appear. Editing the text
after validating invalidates the evidence — that is deliberate, because the whole
failure mode is publishing text nobody checked.

The match tolerates only copy-paste noise: line endings, trailing whitespace, and
collapsed blank-line runs. It does not tolerate edited words.

Two cases pass without evidence, both loudly: a payload whose copy cannot be read
(the hook will not block on its own ignorance) and a deliberate single-call
override via `BAE_DRAFT_GATE_SKIP=1`.

**Not yet covered:** copy handed to a human who publishes it manually. The hook
sees publish calls, not handoffs. Tracked on XOS-249.

---

## Pre-Publication Gate (MANDATORY)

**Every piece of content must pass both gates before `status: ready` or any publish action.**
Skipping either gate is a Ground Zero violation (Irreversible-Action Invariant — LinkedIn cannot un-send, Substack newsletters reach all subscribers).

### Gate 1 — Structural (post_validator.py)

Checks character limits, markdown bleed, pipe characters, HTML, URL suppression, promo language.

```bash
python3 "$(dirname "$0")/post_validator.py" \
  --platform linkedin_post \
  --text "<post body>"
```

Exit 0 = PASS. Exit 1 = FAIL (hard block — revise before Gate 2). Exit 2 = WARN (review then proceed).

### Gate 2 — Semantic (social-content-readiness-check)

Runs three parallel LLM judges (tone/authenticity, IP/patent firewall, narrative clarity) plus metadata completeness. Uses OAuth CLIs — no API key required (claude → gemini → codex fallback chain).

```bash
GATE=$(ls -v ~/.claude/plugins/cache/xos/career-intelligence/*/rules/social-content-readiness-check/HOW.py 2>/dev/null | tail -1)
if [ -z "$GATE" ]; then
  echo '{"verdict":"BLOCK","reason":"social-content-readiness-check script not found — plugin may need reinstall","remediation":"Run: claude plugin update career-intelligence@xos --scope user"}'
  exit 1
fi
python3 "$GATE" \
  '{"text":"<post body>","platform":"linkedin","title":"<campaign title>","metadata":{"audience":"<target audience>","surface_coverage_matrix":"<path or description>"}}'
```

Exit 0 = PASS → ship. Exit 1 = BLOCK → revise and re-run both gates. Exit 2 = WARN → surface to human for approval before ship.

**Gate sequence:** Gate 1 must PASS before running Gate 2. A Gate 1 FAIL is not forwarded to Gate 2.

**CI / no-key environments:** Set `SKIP_LLM_JUDGES=1` to bypass the LLM panel (Gate 2 returns WARN, not BLOCK). Gate 1 always runs. Human review is required before ship when running in CI mode. To enable LLM judges in CI, set `ANTHROPIC_API_KEY` as a GitHub Actions secret and omit `SKIP_LLM_JUDGES`.

**Gemini auth:** `~/.gemini/settings.json` must have a valid auth type. If gemini times out, it is skipped and the ip_safety judge falls back to `claude`. To fix: set `GEMINI_API_KEY` in `~/.claude/settings.json` env section or run `gemini auth login` to switch to OAuth.

---

## Per-Content Publish Gates (MANDATORY — run immediately before each publish action)

**These gates fire per-content-piece, after the Campaign Pre-Flight passes.** Each is a one-way-door guard: publishing is irreversible, so the gate must pass before the agent touches any publish UI or API.

Run order: Pre-Flight → (for each component) Per-Content Gate → Pre-Publication Gate → PUBLISH.

---

### Substack Publish Gate

**When:** Any Substack post that triggers an email send to subscribers. Also fires on republish/resend actions.

```bash
GATE=$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/substack-publish-gate/HOW.py 2>/dev/null | tail -1)
python3 "$GATE" '{
  "platform": "substack",
  "action": "publish",
  "is_email_send": true,
  "is_resend": false,
  "email_send_confirmed": false,
  "post_title": "<title>",
  "post_excerpt": "<first ~500 chars of body>",
  "word_count": <N>,
  "has_hook": true,
  "has_cta": true,
  "section": "<Substack section name — omit for single-section publications>",
  "tags": ["tag1", "tag2", "tag3"]
}'
```

**`email_send_confirmed` must be explicitly set to `true` by the human in the current turn.** Standing approvals do not cover email sends. `is_resend: true` is always BLOCK — no exceptions.

Gates: `resend_block` (inviolable) → `email_send_gate` (human confirmation) → `completeness` (≥300 words + hook + CTA) → `metadata` (section + tags — WARN if absent on email sends) → `quality` (LLM judge on excerpt).

Exit 0 = PASS (safe to publish). Exit 1 = BLOCK.

---

### LinkedIn Article Publish Gate

**When:** Before publishing or updating a LinkedIn Article (Pulse article).

```bash
GATE=$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/linkedin-article-publish-gate/HOW.py 2>/dev/null | tail -1)
python3 "$GATE" '{
  "platform": "linkedin_article",
  "article_title": "<title>",
  "article_content": "<full article body>",
  "article_excerpt": "<first ~500 chars>",
  "char_count": <N>
}'
```

Gates: `placeholder_block` (REPLACE_ tokens) → `backlink_check` (missing Substack/honey-pot CTA) → `cta_check` (weak or missing CTA) → `quality` (LLM judge on excerpt).

Exit 0 = PASS. Exit 1 = BLOCK.

---

### LinkedIn Post-on-Article Gate

**When:** Before publishing the LinkedIn hub post that shares a LinkedIn Article URL. This is the spoke post in the hub-spoke flywheel (the "Post Hub").

```bash
GATE=$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/linkedin-post-on-article-gate/HOW.py 2>/dev/null | tail -1)
python3 "$GATE" '{
  "platform": "linkedin_post",
  "post_body": "<full post body>",
  "article_url": "https://www.linkedin.com/pulse/..."
}'
```

Gates: `external_link_in_body` (non-linkedin.com URLs = BLOCK) → `article_url_format` (must be linkedin.com/pulse/) → `placeholder_in_post` (REPLACE_ tokens = BLOCK) → `hook_visibility` (first line < 10 chars = WARN).

Exit 0 = PASS. Exit 1 = BLOCK. Exit 2 = WARN.

---

### X CTA Resolution Gate

**When:** Before publishing an X (Twitter) thread as part of a campaign. Validates that CTAs are in the reply tweet, not the thread body.

```bash
GATE=$(ls -v ~/.claude/plugins/cache/xos/brand-amplification/*/rules/x-cta-resolution-gate/HOW.py 2>/dev/null | tail -1)
python3 "$GATE" '{
  "platform": "x_thread",
  "thread_tweets": ["Tweet 1 text", "Tweet 2 text", "..."],
  "reply_tweet": "Full piece: https://substack.com/...",
  "hashtags": ["#tag1", "#tag2"]
}'
```

Gates: `external_link_in_thread_body` (URLs in main tweets = BLOCK, move to reply) → `cta_in_reply` (reply must exist + contain URL) → `placeholder_check` (REPLACE_ tokens = BLOCK) → `hook_strength` (first tweet < 50 chars = WARN).

Exit 0 = PASS. Exit 1 = BLOCK. Exit 2 = WARN.

---

## Scheduled First-Comment Gate (MANDATORY — 48h before any scheduled LinkedIn post)

Rule id `linkedin-scheduled-first-comment-48h` (Anand, 2026-12-28). A scheduled LinkedIn feed post is not schedulable until its `first_comment` is SAVED and JURY-PASSED at least 48h before the publish time:

`first_comment: { text (non-empty, links the essay), saved_at, jury: { verdict: "PASS", text_sha256: sha256(text), families: [>=2], at } }`

- The jury result is tied to the EXACT text by hash. Edit the text after the jury and the hash no longer matches: re-run the jury.
- Missing, empty, bare-string, late (saved or juried inside the 48h window), single-family jury, or hash mismatch => BLOCK. Fail closed: an unparseable schedule or unreadable posts file also BLOCKs.
- No brief, status report or hand-off may say a first comment "will go up" unless that field is saved and jury-passed. Pass the text as `claims_file` and the gate blocks the claim itself.
- A post scheduled less than 48h out cannot satisfy this. Reschedule it; do not waive the gate.
- Scope: LinkedIn feed posts. Group posts, comments and replies are out of scope; published/cancelled items are skipped.

```
bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/linkedin-scheduled-first-comment-48h | tail -1)/handler.ts" '{"target":"/abs/linkedin-posts.json","claims_file":"/abs/brief.md"}'
```

Exit 0 = PASS, 1 = BLOCK (surface the remediation, do not schedule or report). Origin: 2026-12-28 "Build the harness before the product." went live 08:00 PT with no saved first comment; it was posted 14:21 PT. Same contract as the Brand Management Bot box's `gate.py first-comment-check`.

## Execution Flow
1. **Pre-flight:** Run `validate-campaign-preflight.py` once for the entire campaign. BLOCK = fix before proceeding.
2. **Per-component:** For each content piece, run the appropriate Per-Content Publish Gate above before touching any publish UI.
3. **Pre-publication:** Run Gate 1 (structural post_validator.py) → Gate 2 (semantic social-content-readiness-check) on the final copy.
4. **Act:** Trigger Platform Modules. Human approves each send — no standing approval covers irreversible sends.
5. **Observe:** Modules execute using current algorithmic rules.
6. **Measure:** Hand off to the Distribution Analytics Engine after a window to collect data.
7. **Learn:** Use updated insights for the next campaign.

---

## Campaign Lesson Store (XOS-250) — record everything, conclude almost nothing

The engine used to ship campaigns and learn nothing from them. `lesson_store.py`
is the memory across campaigns.

**Record one row per asset when a campaign's numbers are pulled:**

```python
import lesson_store as ls
ls.record_asset(
    campaign="12-token-yield", asset_id="hub-article", surface="linkedin_article",
    attributes={"format": "article", "mentions": {"count": 1, "own_page": True, "resharers": 0},
                "age_at_measurement_min": 96},
    outcomes={"impressions": 347, "engagements": 9, "profile_views": 2, "followers": 0},
    effort={"variants_written": 1, "review_passes": 3, "total_minutes": 120},
)
```

**`effort` is not optional.** The goal is reallocating hours, not building a
dashboard — and you cannot reallocate time you never recorded. Without
`total_minutes`, "0.07% engagement" is half a ratio and the store can never say
"stop spending that hour."

**`attributes` is open on purpose.** Dimensions we have not named yet get
preserved rather than silently dropped.

**Read the digest with `python3 lesson_store.py`.** It will refuse to tell you
anything directional until 15 campaigns are recorded, and it reports n every
time. That refusal is the feature. Campaign 12 is row one, not a finding — a
single campaign cannot teach us anything about LinkedIn's algorithm, and a prior
asserted today would be noise dressed as signal.

**Group impressions do not count toward headline success** by default. That is a
default, not a verdict: keep posting to groups, keep recording them, and let the
table settle whether they earn their hour.

**Do not run a "what did we learn" pass per campaign.** Directionality emerges
over quarters; a per-campaign retro invites exactly the overfitting-to-noise this
store is built to prevent.

---

## Flywheel Ship Gate (MANDATORY before declaring a campaign complete)

`campaign-preflight` gates the **PLAN** — is every surface enumerated.
This gates **EXECUTION** — did every in-scope surface actually ship.

```bash
bun run "$(ls -vd ~/.claude/plugins/cache/xos/brand-amplification/*/ | tail -1)rules/flywheel-ship-gate/handler.ts" \
  '{"target":"/abs/path/campaign-master.md","claim":"complete"}'
```

For every in-scope surface it requires **all three**: a terminal status, a
recorded URL, and a URL that resolves. Any surface that is pending, URL-less or
dead **BLOCKS** the "campaign complete" claim.

**Why a URL is non-negotiable:** "it shipped" without one is unfalsifiable. A
surface with no URL is not shipped, it is remembered.

`claim: "in-progress"` downgrades the same findings to WARN — an incomplete
campaign is only a violation once you *claim* it is complete.

**Origin:** 2026-08-16, campaign 12. The flywheel was declared finished while a
requested deliverable had never shipped, and surface statuses still read TODO for
surfaces that were live. `campaign-completeness` passed, because the PLAN was
complete.

**One enforcement path only (XOS-240).** This rule lives here, in the plugin, and
nowhere else. It briefly existed in both `~/cyborg/rules/` and a proposed `HOW.py`
— two paths for one slug, which the signal-pollution invariant forbids: a rule
that runs from two places can disagree with itself, and fixing one copy silently
leaves the other wrong.

<!-- playbook-gates:begin -->
## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)

This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.

| Rule | Gate | Runs |
|---|---|---|
| R1.1 | `canon-credential-gate` | pre: any card, footer, CTA or post |
| R1.2 | `canon-credential-gate` | pre: any CTA or Substack item |
| R1.3 | prose only | a permission, not a constraint: it grants approved-source status and has nothing to violate. Its enforceable half (the jury) is R4.7 |
| R2.1 | prose only | descriptive table of platform roles; the enforceable rules acting on it are R2.2, R2.3 and sections 3 to 15 |
| R2.2 | `jury-approval-gate` | pre: any Substack Notes post |
| R4.4 | `jury-approval-gate` | pre: applying any jury fix |
| R4.5 | `jury-approval-gate` | pre: any public action |
| R4.6 | `jury-approval-gate` | pre: asking the owner for approval |
| R4.7 | `jury-approval-gate` | pre: any public action on any platform |
| R4.8 | `claim-safety-gate` | pre: any draft with a number or quote |
| R4.10 | `claim-safety-gate` | pre: any public text |
| R5.7 | `flywheel-sync-gate` | post: any published-article update |
| R5.8 | `jury-approval-gate` | pre: sending any draft for review |
| R9.1 | `distribution-warmup-gate` | pre: any WhatsApp warm-up |
| R9.2 | `distribution-warmup-gate` | pre: any WhatsApp send |
| R9.3 | `distribution-warmup-gate` | pre: any text mentioning the community |
| R9.4 | `distribution-warmup-gate` | pre: any Pitch Form submission |
| R14.1 | `ops-receipt-gate` | pre: asking the owner anything |
| R14.2 | `ops-receipt-gate` | post: every action |
| R14.3 | `ops-receipt-gate` | pre: choosing a route |
| R14.4 | `ops-receipt-gate` | pre: any browser route |
| R14.6 | `playbook-coverage-check` | CI and pre-commit: every playbook change |
| R14.8 | `action-scope-gate` | pre: any publish, resend or direct outreach |
| R14.9 | `playbook-coverage-check` | CI and pre-commit: every playbook change |
<!-- playbook-gates:end -->
