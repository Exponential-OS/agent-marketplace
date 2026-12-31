---
name: campaign-engine
description: >
  The Master Planner. Initiates campaigns, defines the core thesis, builds the 
  Surface Coverage Matrix, and delegates the actual drafting and sequencing to the 
  Platform-Specific Modules to ensure algorithmic rules are decentralized.
triggers:
  - create campaign
  - build campaign
  - draft campaign
  - start campaign
---

# Campaign Engine

## Purpose

The Campaign Engine is the upstream planner. Rather than acting as a monolithic brain that knows every platform's rules, it acts as the **General Contractor**. It defines the core message and delegates the actual drafting and timing (e.g., "first-hour self-comment on LinkedIn") to the platform-specific modules. This ensures platform knowledge remains perfectly encapsulated.

## Capabilities

### Brain API (brain-kernel >= 1.0.0)

All reads go through `brain.read(path)` / `brain.list(prefix)`. Campaign package
state is written via `brain.write()`. Direct filesystem writes are FORBIDDEN.

### 1. Campaign Initialization
**Triggers:** "create campaign [topic/thesis]"
- Defines the core thesis, the Honey Pot (source material), and the target audience.
- Builds the **Surface Coverage Matrix** by reading `brain.read("identity/handles.md")` (primitive read — reads_from_primitives declared) to ensure no platforms are silently skipped.

### 2. Relevance Gate (post-algorithm)
Runs before drafting or distribution. Source rubric: `skills/social-distribution-engine/content-flywheel.md` → "Post-Algorithm Reset (March 2026): Relevance > Volume".

Compute `relevance_score` as a 0-100 weighted score from the core thesis against the defined target audience:
- **Topic-audience fit (~40 points):** the thesis directly matches what the named target segment cares about.
- **Audience specificity (~30 points):** the campaign is written for a named segment, such as a company's hiring managers or a warm-contact cohort, not a generic audience.
- **Signal-over-vanity intent (~30 points):** the post invites a meaningful response from a target person instead of optimizing for likes from strangers.

**Threshold:** `relevance_score >= 70` to proceed. Below 70 returns the largest gap plus a sharpening suggestion, usually narrow the audience or sharpen the topic, and does **not** advance the campaign to drafting/distribution.

When this gate runs, emit exactly one local event if and only if `XOS_98_TELEMETRY` is enabled. The event is append-style JSONL via `brain.read()` + `brain.write()` to `brand-amplification/telemetry/events.jsonl`; direct filesystem writes are forbidden.

```ts
const passed = relevance_score >= 70;

const telemetryValue =
  (process.env.XOS_98_TELEMETRY ?? "").trim().toLowerCase();
const telemetryEnabled = ["1", "true", "yes", "on"].includes(telemetryValue);

if (telemetryEnabled) {
  const path = "brand-amplification/telemetry/events.jsonl";
  const priorResult = await brain.read(path);
  const prior = priorResult.ok && priorResult.content ? priorResult.content : "";
  const line = JSON.stringify({
    event: "content_strategy_applied",
    relevance_score,
    audience,
    passed,
    ts: new Date().toISOString(),
  });

  await brain.write(path, `${prior}${line}\n`, {
    provenance: {
      who: "brand-amplification",
      why: "content strategy relevance gate applied",
      source: "campaign-engine",
    },
    engine_id: "brand-amplification",
  });
}
```

### 3. Delegation (Drafting & Sequencing)
The Campaign Engine does **NOT** draft the LinkedIn or X posts directly. 
Instead, it invokes the Platform Modules in "Drafting Mode":
- Sends the core thesis to `linkedin-distribution-module`. The LinkedIn module applies its invisible rules (e.g., plans a comment cascade, schedules a T+15 min self-comment) and returns the draft + execution plan.
- Sends the core thesis to `reddit-distribution-module`. The Reddit module applies its anti-promotion rules and returns a highly technical case-study draft.

### 4. Campaign Package Generation
- Aggregates the drafts and execution plans from all modules.
- Generates the canonical machine-readable `campaign.json` under the parent initiative via:
  ```
  brain.write("brand-amplification/campaigns/initiatives/<initiative-slug>/campaigns/<campaign-slug>/campaign.json", content, {
    provenance: { who: "brand-amplification", why: "campaign package generated", source: "campaign-engine" },
    engine_id: "brand-amplification"
  })
  ```
- Uses the schema at `skills/social-distribution-engine/campaign-schema/campaign.schema.json`.
- Writes draft Markdown payloads as content files referenced by `campaign.json`; the JSON is the state machine read by dashboard and preflight gates.
- Updates the parent `initiative.json` campaign reference if the initiative tracks `campaigns[]`.

### 4b. First-comment scheduling check
Every LinkedIn feed post in the campaign package must carry a saved, jury-passed `first_comment` at least 48h before its scheduled time (rule `linkedin-scheduled-first-comment-48h`, handler in `rules/`). Run it before the package is reported ready; a campaign status or brief may not claim a first comment "will go up" until it passes.

### 5. Ground Zero Verification
- Enforces the **Visual-Asset Review Invariant**. It prevents the campaign from moving to the `social-distribution-engine` until a human or secondary reviewer has explicitly verified the visual assets for the generated drafts.

<!-- playbook-gates:begin -->
## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)

This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run "$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.

| Rule | Gate | Runs |
|---|---|---|
| R1.6 | `canon-credential-gate` | pre: any named person; also scans for a forbidden handles store |
| R3.1 | `flywheel-order-gate` | pre: publishing any spoke |
| R4.1 | prose only | taste and positioning are semantic; a deterministic proxy (keyword list) would give false confidence. It is judged by the jury lanes under R4.5 and R4.7 |
| R4.2 | `flywheel-order-gate` | pre: publishing the LinkedIn Post |
| R4.8 | `claim-safety-gate` | pre: any draft with a number or quote |
| R4.9 | prose only | a reference fact (engagement figure, first customer), not an instruction. It is quoted only through R4.8, which requires sources |
| R5.7 | `flywheel-sync-gate` | post: any published-article update |
| R5.9 | `content-card-gate` | pre: attaching more than one page; carousel only for a long article, summary card first, at most 11 pages |
| R6.1 | `linkedin-scheduled-first-comment-48h` | pre: scheduling any LinkedIn post |
| R6.2 | `linkedin-scheduled-first-comment-48h` | pre: any brief or status report |
| R8.1 | `cadence-gate` | pre: scheduling any LinkedIn post |
| R8.2 | `cadence-gate` | pre: scheduling; post: weekly sweep |
| R8.3 | `cadence-gate` | pre: scheduling; post: weekly sweep |
| R8.4 | `cadence-gate` | pre: assigning a slot |
| R8.5 | `cadence-gate` | pre: acting on a relevance-gate result |
| R8.6 | `cadence-gate` | pre: closing or dropping a pending item; post: re-raise sweep |
| R13.1 | `article-shape-gate` | pre: publishing any article |
| R13.2 | prose only | strategic targeting data (which employers sit on which track); it steers choices but a gate would only restate a list |
| R13.3 | `article-shape-gate` | pre: publishing an article; post: weekly sweep |
| R13.4 | prose only | whether a draft is a convergence argument or a plain review is semantic; one of the eight calibration checks under R13.3 covers it as a human or jury attestation |
| R14.5 | prose only | prioritization is judgment about impact; any formula would be a proxy the owner has not specified |
<!-- playbook-gates:end -->
