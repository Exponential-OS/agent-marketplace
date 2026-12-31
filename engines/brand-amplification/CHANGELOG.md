<!-- product-vs-solution: example -->
# Changelog

## [0.72.2] - 2026-12-30 - R14.10: reject metrics and comments collected from the wrong platform

- A dry run found that the LinkedIn-only route returned LinkedIn metrics for X, Substack, Threads, Instagram and Facebook. Both collection loops now skip linkedin-community for every platform except LinkedIn, require the collector to declare the platform actually read, and reject records whose platform or post URL differs from the requested one. Comment collection now uses the tools of the route being tried. Learning treats posts without URLs as distinct when their hooks differ.

## [0.72.1] - 2026-12-30 - R15: LinkedIn engager follow loop retired (LinkedIn Premium automated follow); X loop unchanged

Anand 2026-12-30 retired the LinkedIn engager loop (invite 2nd-degree contacts, follow 3rd-degree and beyond) in favor of LinkedIn Premium automated follow.
- `rules/follow-loop-gate` 1.1.0: every LinkedIn action from the loop now BLOCKs (R15.3 `linkedin-engager-loop-retired`, regardless of degree, note or caps). Degree, note-template/jury and 15-follows-a-day checks are removed. Separate LinkedIn activities (company-page invites R10.7, AI & Tech Community invites) are not the loop: declared via `campaign` (`company_page_invite`, `ai_tech_community_invite`) they skip the loop checks and keep only the cross-campaign 15 invites/day cap, ~60 s spacing and stop-on-warning (R15.4). Unfollow stays blocked everywhere (R15.6). X follow plus like (R15.5), sources, exclusions, route, sweep, report, routine approval: unchanged.
- Playbook section 15 (the one playbook): R15.3 replaced, R15.4 trimmed, R15.1/R15.2/R15.8 and implementation notes reworded for X-only, Conflict-register row 18, open item J removed, matrix rows updated. Skill "Playbook gates" blocks regenerated.
- Tests: `tests/playbook/follow_loop_gate.test.ts` rewritten for the retirement and the carve-out.

## [Unreleased] - company-invites: profile first, admin routes only as fallback; landed count de-duplicated

- Discovery reads the operator's LinkedIn profile FIRST. Only if that read fails does it fall back to admin-list routes: Composio, LigoSocial, browser (in that order; linkedin-community is the profile route, not a fallback). A profile failure with a working fallback is still recorded: `discover:profile` ok:false plus a failure-metrics row. 0 pages from every source is still the loud R14.10 failure.
- Brain-log summary double counted profile pages (profile step + pages step = 20). `discover:pages.landed` is now the unique page count in the registry (companies + flagged unverified); the `discover:profile` step carries `landed_counted_in` and `finalizeRun` skips it in the sum. Other loops are unchanged.

## [Unreleased] - company-invites discovery reads the operator's own LinkedIn profile

Anand 2026-12-29: "company pages are on my profile." Composio, LigoSocial and the browser all answer "unsupported" for listing administered pages.
- New `scripts/loops/company-profile.ts`: reads the experience section of `linkedin_username thewhyman` via linkedin-community `get_person_profile` (the ONLY tool that headless session may use), merges it with the registry, never invents ids or credits.
- Admin verdict per page: verified = an admin-list route returned it, or the registry has recorded admin invites (run_history). Everything else is kept in `unverified_profile_pages`, flagged `admin_verified:false`, and never planned or invited.
- A failed or empty profile read is its own `discover:profile` ok:false step (non-zero exit + ALERT). 0 pages from every source is still the loud R14.10 failure.

## [0.72.0] - 2026-12-29 - R14.10 no silent success: loops cannot report ok:true on empty or unverified results

Anand 2026-12-29: "Silent success with empty results is worse than a hard crash... the loops should have gates."
- New `rules/no-silent-success-gate` (R14.10), wired into the runner via `scripts/loops/guard.ts`: every loop run is evaluated after it
  finishes. ok:true with landed 0, no receipt, an unconfirmed action, a failed step, a halted loop, or a due loop that returned nothing is a BLOCK.
- `scripts/background-loop.ts` now writes ONE summary line per run to `brand-amplification/brand-action-log.jsonl` (override: `BAE_BRAIN_LOG`),
  an ALERT line per failing loop (`surface_to: brand-management-bot-morning-brief`), reads both back, and exits 1 on any failure.
  It used to exit 0 always and write nothing to the brain log.
- metrics-learning: empty records throw (the collector's own `error` text is kept) instead of landing 0 with `0 === 0` receipts; the
  collector is now given the ROUTE's tools (was one fixed tool list for every route); linkedin-community gets a `get_person_profile(posts)` hint
  (verified to return impressions and reactions per post). Failed surfaces are not marked done, so they retry next run instead of parking for 6h.
- comments: an item whose state/like cannot be confirmed (reddit comment_state is unsupported on every route) is skipped, flagged `unconfirmable`
  in pending-owner-decision, and the loop continues; an unconfirmed REPLY still halts (possible double post). Reddit `t1_x` and `x` are one comment.
- company-invites: discovery uses the route-restricted discoverer in dry-run too; a failure reports each route's reason and how many pages the registry still lists.
- core: `ETIMEDOUT` classified as timeout; `BAE_LOOP_CLAUDE_TIMEOUT_MS` (default 300000, was 600000) bounds each headless call.
- Generated `run-daily.sh` no longer `exec`s: it logs a loud line and propagates the exit code. (Installed copy at
  `~/Library/Application Support/bae-loops/run-daily.sh` is NOT modified by this change; re-run `install-launchd.ts` to regenerate it.)
- PATH: headless collector calls, the generated run-daily.sh and the LaunchAgent plist now include ~/.local/bin, so uvx can start the linkedin-community MCP.

## [0.71.0] - 2026-12-28 - Anand's later Dec 28 rules: hybrid single card, fixed type spec, follower-growth loop

Anand 2026-12-28 (4:51 to 5:15 PM PT): "teach xos all that you are learning so that it can create right content too."
- Playbook now has 99 rules (was 82): 89 gated, 10 prose-only, 23 distinct gates. New: R5.9 (carousel only for long articles),
  R12.9 to R12.14 (fixed card typography), section 15 / R15.1 to R15.10 (follower-growth loop).
- `lib/gate-kit.ts`: provisional tier. `P()` findings go to `receipt.pending` and never change the verdict, so a gate can WARN about
  a value Anand has not decided without blocking. `lib/card-spec.ts` holds the fixed per-platform spec in one place.
- New `rules/card-typography-gate` (R12.9 to R12.14): spec must equal the platform's fixed spec (never resized per post), shared
  typography, never cut/reword/shrink/split text (a too-tall post is flagged for the owner), scheduled posts' images untouched, alt text.
  The proposed 130-word / 70% fill limits and 40px body are PROVISIONAL: pending warnings only.
- New `rules/follow-loop-gate` (R15.1 to R15.10): sources, exclusions, degree-based action (2nd invite with jury-passed note, 3rd+ follow),
  caps and pacing, X follow plus like, never unfollow, route order and receipts, 7-day follow-back check, Monday report. It never
  schedules anything; a scheduled run needs Anand's routine approval (R15.10).
- `rules/content-card-gate`: default is ONE hybrid card (`twm-hybrid-card`); carousel only for `source_kind: long_article`
  (summary card first, 11 pages max); no auto-split (overflow is flagged); header must carry logo mark, photo, signature, @thewhyman, thewhyman.com;
  per-platform canvases (X 1080x1350, Instagram 1080x1350, Substack Notes and post image added).
- Old canon fixed: `golden-hour-scheduling-check` (Sunday-only bad day; LinkedIn golden window Tue/Thu 7-9 PT), `image-brand-completeness-gate`
  (class overrides can no longer drop @thewhyman or thewhyman.com; tests updated), `cascade-planner` (`canonicalUrl` = thewhyman.com is the comment
  link; Substack is the fallback with a warning). Skill text for Instagram, X and Substack updated.
- Parser (`lib/playbook-coverage.ts`) treats numbered sections other than the conflict register and coverage matrix as rule sections; unnumbered Appendix sections are reference data.
- Still open: `x-distribution-module` short-hook text beyond the lines edited here, wiring gates as hooks, and `/ship-feature` for XOS-579.

## [0.70.0] - 2026-12-28 - one gate per playbook rule, coverage enforced in CI

Anand 2026-12-28: "Different skills should encode this and have gates to check for each rule so that it never gets violated."
- 82 playbook rules now carry ids `R<section>.<n>`. 72 are enforced by deterministic, fail-closed gates that emit receipts
  (`lib/gate-kit.ts`, `rules/*-gate/handler.ts`, 19 new gate dirs including the coverage check, plus the existing first-comment and reddit gates); 10 are prose-only with a
  stated reason. Each owning skill cites its ids in a generated "Playbook gates" block (`scripts/sync-playbook-gates.ts`), never the rule prose.
- `scripts/check-playbook-coverage.ts` + `rules/playbook-coverage-check` fail when a rule has no matrix row, no owning skill citing it,
  no gate, a gate missing from its manifest or tests, a PROSE row without a reason, or a rule bullet with no id.
  `tests/playbook/playbook_coverage_check.test.ts` runs it against the real playbook when `BAE_PLAYBOOK` / `BAE_REQUIRE_PLAYBOOK=1` is set.
- Not done here: the older `golden-hour-scheduling-check`, `image-brand-completeness-gate` exemption and `cascade-planner` still teach the old canon;
  `cadence-gate` and `visual-identity-gate` supersede them for the new rules, wiring them out is XOS-579. Gates are invoked by skills, not PreToolUse hooks.

## [0.69.0] - 2026-12-28 - linkedin-scheduled-first-comment-48h gate

New rule `rules/linkedin-scheduled-first-comment-48h` (handler.ts, Bun): every scheduled LinkedIn feed post needs a non-empty,
essay-linking `first_comment` saved and jury-passed (>=2 families, PASS, sha256 tied to the exact text) at least 48h before publish.
Fails closed on missing/late/unjuried/edited-after-jury, unparseable schedule, or unreadable posts file, and blocks any brief or
status text claiming a first comment "will go up" without that evidence. Documented in social-distribution-engine,
linkedin-distribution-module and campaign-engine. 14 tests. Origin: 2026-12-28 post went live 08:00 PT with no first comment (posted
14:21 PT). Same rule id and contract as the Brand Management Bot box's gate.py first-comment-check. Not yet a PreToolUse hook.

## [0.68.1] - 2026-12-23 - live Loop 3: LigoSocial may discover administered company pages

Fixes the live capability table in scripts/loops/live.ts: CAPABILITY.ligosocial.discover_pages was false, so a LIVE
Loop 3 skipped LigoSocial for page discovery even though the 2026-12-22 dry-run discovered all 3 administered pages via
that route (LigoSocial ligo_list_profiles lists the company pages the user manages). credits and invite for LigoSocial
stay false (no LigoSocial tool for invite credits or invite-to-follow). Regression test added.

## [0.68.0] - 2026-12-22 - background-loop: three auto-starting loops, live executors, reply feeder, daily launchd

Adds to the block below: live like/support, reply, fresh-state, invite and credits executors with capability-aware
routing (`scripts/loops/live.ts`); Loop 2 drafter + 2-family jury + exact-text owner approval (`scripts/loops/drafter.ts`);
`scripts/install-launchd.ts` for a daily LaunchAgent. Real subprocess runners are blocked under `NODE_ENV=test`. Live writes
remain opt-in via `BAE_LOOP_LIVE=1`; the installed job is dry-run until the owner confirms.

### background-loop: THREE separate auto-starting loops (first cut)

New skill `background-loop` with three distinct loops (own steps, cadence, lock, state, receipts, failure metrics, outputs under `brand-amplification/loop/<name>/`), all auto-started from the SessionStart hook:
1. `metrics-learning`: collect + enhance post metrics on 7 surfaces, learn what works / not, write back to `signals/performance-history.jsonl` and `performance-learnings.json`.
2. `comments`: like/support comments and reply to every comment under jury (>=2 families) + exact-text owner approval; LinkedIn real mentions; dedup; unapproved drafts kept as pending-owner-decision and re-raised.
3. `company-invites`: discover EVERY administered LinkedIn company page at runtime, merge into `linkedin-company-invites.json`, spend only each page's fresh free credits, never paid.
Loops 2 and 3 are dry-run unless `BAE_LOOP_LIVE=1`; the live executors are deliberately unwired until the owner approves. Not yet version-bumped, vendored or installed.

## [0.67.0] — 2026-12-14 — XOS-519: the image gate no longer blocks a conforming nugget card

`image-brand-completeness-gate` hard-required `thewhyman.com` on every image. The
2026-12-13 footer decision gives nugget cards and carousels a footer of `@thewhyman`
and `thewhyman.blog` only, so a card built to the decision exited 1 on
`Missing required brand token 'thewhyman.com'` (reproduced against 0.66.0; adding only
that token took it to WARN). Anand confirmed non-nugget images still need `.com`, so the
fix is per-class, not dropping the token.

- New optional `image_class`: `asset.image_class` per asset in `campaign.json` (so
  `validate-campaign-preflight.py` is unchanged), else `image_class` in the input JSON.
- New spec shape `image_requirements.by_class.<class>`: a key it sets replaces the
  top-level list for that class, an absent key inherits.
- **Fails closed at every layer.** Unknown class (including a spec with no `by_class`),
  unknown key, wrong type, empty list, empty-string token, malformed `by_class` anywhere
  in the map, and an invalid input-level class (in every mode) all exit 1 naming the
  offending path. A typo can never silently pick a weaker rule set.
- Non-object context JSON and non-string `campaign_file` / `html_file` / `brand_spec`
  now BLOCK with a JSON verdict instead of a Python traceback (predates this change).
- No class: behaviour unchanged. Single-file verdicts gain `image_class: null`; campaign
  verdicts gain an `image_classes` map and `passed` stays a list of filenames.
- Rollout: install 0.67.0 before `by_class` lands in a live `brand-spec.json`. The
  0.66.0 gate ignores an unknown `by_class` key rather than erroring.
- Not in this release: the live `brand-spec.json` (workspace data) and its
  `bottom_bar_format`, which still lacks `thewhyman.com`. Separately, XOS-527: preflight
  reads `status` while this gate emits `verdict`, so preflight shows this gate as WARN
  whatever the outcome (predates this release, not changed here).

## [0.66.0] — 2026-10-26 — XOS-353: the plugin no longer ships one person's identity as product behaviour

The ship gate found 5 personal-path violations here. Fixing those first turned up
a worse class the gate cannot see, because its scope is `SKILL.md` / `plugin.json`
/ `hooks.json` / `*.sh` and these are in `.ts`: **two shipped code paths had a
specific person's identity compiled into them, so they could never work for a
customer.**

- `platforms/substack.ts` — one publication's domain was hardcoded in THREE places
  (the navigation target, the draft-page origin assertion, and the final-URL
  check). Every customer who ran the Substack pusher was driven at the
  maintainer's newsletter. Now `BAE_SUBSTACK_DOMAIN`, validated to a hostname,
  with **no default** — a wrong default is what produced the bug.
- `platforms/linkedin.ts` — `assertOwnPost` matched one person's display name, so
  for everyone else the ownership check could never pass and the LinkedIn path
  was dead. It failed CLOSED, which is why nothing surfaced it: a safety check
  that always says no is indistinguishable from one that works. Now
  `BAE_LINKEDIN_ACTOR`. The pairing it enforces is unchanged — `"Someone Else •
  You"` still aborts, because the "• You" badge alone was never the test.
- `platforms/linkedin.ts` — `checkHoneypotChain(..., domain)` defaulted to the
  maintainer's newsletter, so an omitted argument verified the wrong funnel and
  passed. Required now; there is no correct default.

Three documents described defaults that **0.65.0 had already changed**, which is
the blast radius of that release rather than a new bug — and worse than the
original leak, because a reader following them configures a path the code no
longer reads:

- `skills/quote-flywheel/SKILL.md` claimed the deck default was a private
  workspace file; it is `~/.brand-amplification-state/cyborg-quotes.md`, and
  `BAE_QUOTE_DECK` was shipped undocumented.
- `rules/reddit-prepost-viability/README.md` likewise, for both the ledger and
  the citation index.

Pointers that went nowhere:

- Both `## Lessons Repository` sections told the agent to update a markdown file
  that exists in no installation. They now point at `lesson_store.py`, which is
  what the repo actually built for this. `linkedin_post_lint.py` already documents
  why: of 13 lessons written to prose docs, 1 became something that ran.
- `MCP-REQUIREMENTS.md` pointed at `launchers/` at the repo root; it is nested
  under `skills/brand-mcp-setup/`.
- `platforms/substack.ts` pointed at a browser launcher in a private workspace
  rather than the one this plugin ships.

Other personal content removed: the maintainer's Reddit handle from a schema
example, a seed file, two docstrings and a skill; their social handle from a
PASS example in `flywheel-cta-quality-check`; an internal WIP handoff path from
the README's provenance line.

**One behaviour change to be aware of on upgrade.** `analytics-sync-watch` scanned
two campaign roots, the second named after one maintainer's folder layout and
joined to *every* customer's `$CAREER_HOME`. The default is now the plugin's own
`brand-amplification/campaigns/` alone. If you keep campaigns anywhere else,
including that original `WIP/branding-product/articles` path, set
`BAE_CAMPAIGN_DIRS` (colon-separated, absolute or `$CAREER_HOME`-relative) or the
sync will stop seeing them.

**Three defects in this change were caught by the cross-family judge panel**, two
of them by both families independently, and are fixed here rather than shipped:

- `substackDomain()` stripped a leading `www.` and `pushDraft` unconditionally
  prepended one. Correct only for a custom domain that happens to use `www`, and
  wrong for every standard `<name>.substack.com` — the shape most customers have.
  The hostname is now used verbatim.
- The validator is case-insensitive but `location.origin` is lowercased by the
  browser, so a mixed-case value passed validation and then failed the origin
  identity check with nothing to explain why. Lowercased on the way in.
- Narrowing the scan list was documented here and in the README, and a cron run
  reads neither. The no-data verdict now names `BAE_CAMPAIGN_DIRS` and says the
  default changed in 0.66.0, at the moment monitoring goes quiet.

One finding was reviewed and not acted on: colon-separated `BAE_CAMPAIGN_DIRS`
would split a Windows drive letter. True, and out of scope — this plugin is
macOS/Linux throughout (`~/` paths, shell launchers, a local Chrome on :9222) and
claims no Windows support anywhere.

### Second judge pass — a pre-existing authorization bypass

Re-submitting the corrected diff surfaced a defect **older than this PR**, in the
check it was already touching:

- `assertOwnPost`'s pattern had **no leading anchor** and was tested against the
  actor block flattened to one line, so it matched anywhere in it. With owner
  `Test Owner`, the actor block `Not Test Owner • You` was **ACCEPTED**.
  Reproduced before fixing. Anyone whose display name merely *ends* with the
  owner's passed an authorization gate. `/Anand Vallamsetla\s*•?\s*You\b/` had
  exactly the same property, so this shipped for as long as the check has existed
  and making the name configurable would have carried it forward untouched.
  The owner's name must now START a line of the block.
- The anchor has to be per LINE: the actor block is `<group>\n<name> • You\n<age>`,
  so anchoring the flattened string would have rejected every group post — a
  security fix that becomes an outage. `actorLines()` keeps the structure.
- **The fixture was hiding this.** It interpolated a literal `\n` into HTML
  source, which every engine collapses to a space, so the suite was feeding the
  check a flattened block the real DOM never produces. It builds block elements
  now, and `innerText`'s line behaviour was verified rather than assumed.
- The migration note was on the no-data path only. If the owned directory has any
  campaigns the run looks healthy while campaigns elsewhere vanish — the quiet
  case was the one that needed the warning. It is on every verdict now, and
  silent once `BAE_CAMPAIGN_DIRS` is set.

- The tiebreaker lane caught one more: `options.domain ? … : process.env` is a
  truthiness test, so an injected empty string fell through to the environment's
  publication instead of failing validation the way the comment above it claims.
  `!== undefined` now.

### Third judge pass — the leading anchor was not enough either

With the panel's own JSON extractor repaired (XOS-335), both lanes returned real
verdicts for the first time, and both found the ownership fix still bypassable:

```
owner "Test Owner"  vs  "Test Owner You Know • 2nd"     -> ACCEPTED
owner "Test Owner"  vs  "Test Owner • You (Admin) / x"  -> ACCEPTED
```

The first worked because the separator was **optional** (`•?`), so a longer
display name beginning with the owner's and containing the word "You" satisfied
the whole pattern. The second because nothing anchored the **end**, so arbitrary
text could follow the badge. Both reproduced before fixing. The separator is
required now (`•`, `·` or `|` — the three LinkedIn renders) and the line must end
after the badge or after a further separator-led segment such as `• 2nd`.

This fails closed if the separator ever disappears from the rendered block: every
post refused rather than mis-attributed. For a check that gates acting on a post
that is the correct direction, and the abort names exactly what it expected.

Also from that pass: the in-page copy in `groupPost` did not filter blank lines
the way `actorLines` does, so the two checks differed — the stricter one is
decorative the moment they disagree. And `campaign_dirs_note()` ignored an
explicit `campaigns_dirs` from the caller, so a run scanning someone's own roots
was told "Scanning only brand-amplification/campaigns". Both fixed.

### Merged with PR #22 — two sessions built this fix in the same hour

A second session shipped `fix/xos360-configurable-owner-identity` 51 minutes after
this PR opened, touching 14 of the same 16 files. Nobody had claimed XOS-353 on
Linear, so neither session saw the other. Reconciled here rather than picking a
winner, because **neither branch was correct alone**:

**Taken from #22** — `platforms/_identity.ts`, a shared resolver for owner name
and publication domain that reads `BRAND_OWNER_NAME` / `HONEY_POT_DOMAIN` and
then the brand-spec `sde-onboarding` already writes. Strictly better than this
branch's two separate env reads: a customer who completed onboarding is
configured for free. Also its `checkHoneypotChain(domain = requireHoneyPotDomain())`
over this branch's required parameter.

**Kept from here** — the ownership pattern, because #22 made the name
configurable while keeping every bypass intact. Verified against its actual code:
with owner `Jane Doe` it accepted `Not Jane Doe • You`, `Jane Doe You Know • 2nd`,
`Jane Doe • You (Admin) / x` and `Jane Doe • You • Impostor • 2nd`. Four passes of
the cross-family panel were needed to close those, and that work is the only thing
separating the two branches on the security question.

Also kept: the hostname handling. #22 builds `https://www.${domain}`, the same
`www.`-prepend two judge families independently flagged here — it turns every
standard `<name>.substack.com` into a hostname that does not serve the editor.

**Split cleanly along the seam:** `_identity.ts` answers *who the owner is*;
`linkedin.ts`/`substack.ts` answer *what proves a post is theirs* and *is that
even a hostname*. Those are different questions and they now live in different
files. A duplicate `escapeRe` in both was removed — TypeScript caught it, which
is the argument for the compiler-output test #22 also preserved.

### Fourth judge pass — and where I stopped

- The trailing segment was `.*`, so an attacker whose display name contains `•`
  could supply the apparent badge themselves and let the wildcard swallow the
  real one: `Test Owner • You • Impostor • 2nd` was **ACCEPTED** for owner
  `Test Owner`. The suffix is an **allowlist** now (`1st`, `2nd`, `3rd(+)`,
  `Following`, `Premium`) rather than a wildcard — the same denylist-vs-allowlist
  argument every other gate in this tree lost once already.
- Both lanes caught `campaign_dirs_note()` comparing against the *environment's*
  `CAREER_HOME` while `main()` resolves it from `ctx` first, so a ctx-supplied
  home suppressed the migration warning entirely. It compares against the home
  actually in use now.

**Stopped here deliberately, with one finding open.** The OpenAI lane also showed
that `assertOwnPost` accepts **any line** of the actor block, so a LinkedIn group
whose *name* is `<owner> • You` satisfies the check on someone else's post. That
is real and pre-existing — every version of this check has had it — and it cannot
be fixed from a regex: after `innerText`, the group title and the author line are
both just lines. The fix is to read the author's name from its own DOM node, and
guessing that selector makes the gate throw on every legitimate post. Filed as
**XOS-358** with the exact attack and the steps to close it, rather than shipped
as a guess or left inside a PR description where it would read as resolved.

Reviewed and **rejected with evidence**: a claimed regex-injection through
`new RegExp(J(ownActorPattern()))`. Built the page expression and compared — the
page-constructed regex is identical to the in-process one. Also rejected:
`escapeRe` not escaping `/`. The
pattern reaches page JS through `JSON.stringify`, which escapes quotes,
backslashes and newlines, and `/` is not a metacharacter in a `RegExp` built from
a string. No injection path.

Verified rather than asserted: 134 Bun tests pass (was 115) and the ship gate
reports PASS where it reported BLOCK. The four new guards were mutation-tested —
re-introducing a default owner, accepting the "• You" badge without a name,
re-introducing a default publication, and disabling hostname validation each
fail the suite. The tests deliberately use a name and a `.test` domain nobody
holds, so a returning literal cannot keep them green. The judge panel itself was
down when this change was first submitted to it — all three lanes dead on stale
model pins — and was repaired under XOS-335 before this review could run.

## [0.65.0] — 2026-10-25 — XOS-349: plugin defaults no longer point at a maintainer's private workspace

- `rules/reddit-prepost-viability/check.py` — `DEFAULT_LEDGER_PATH` and `DEFAULT_RESEARCH_PATH` resolved to a directory inside one specific maintainer's private workspace. This plugin ships through a PUBLIC marketplace, so on every other machine both files are absent and the gate degraded to WARN while printing a path from a tree the reader has never seen. Now: `BAE_REDDIT_LEDGER` / `BAE_REDDIT_RESEARCH` env overrides, else the plugin's own state dir for the ledger and the rule's own directory for the citation index. Same shape `lesson_store.py` and `gate_ledger.py` already use here.
- `scripts/quote-selector.ts` — same defect, same fix: `BAE_QUOTE_DECK`, else `~/.brand-amplification-state/`.
- The replaced literals are **not** repeated in the new comments. Restating a path in a comment republishes exactly what the change removes, and a guard written for this change caught that on the first attempt.
- Behaviour verified rather than assumed: with no env set, a first run now reports its own `~/.career-os-state/...` and the rule-local research path; with the env vars set, both are honoured. All 5 Python suites and all Bun suites pass.
- Found while auditing leak-gate coverage: 4 of the org's public repos exist and the gate is wired into 1. `plugin-user-content-gate` was built to catch exactly this class and is unwired, on a legacy `HOW.sh`, and scanning `plugins/` when the marketplace vendors to `engines/`. Tracked on XOS-349 — this entry fixes the product bug, not the gate.

## [0.64.0] — 2026-10-24 — XOS-328: LinkedIn conventions linter wired into the publish path

- **Changelog entry added retroactively on 2026-10-25.** 0.64.0 shipped and was vendored to the marketplace without one, so the released version was invisible in this file. Recording it rather than renumbering, since the version is already published.
- `post_validator.py` — `_apply_linkedin_lint()` runs the 11-check LinkedIn conventions linter inline on the publish path. It had existed as a standalone script wired into nothing.
- `_LINT_ALREADY_ENFORCED` marks the three checks the validator already enforced (`markdown_bleed`, `body_links`, `hashtags`) so they are not double-reported.
- The result object carries `"lint": {"ran": ...}` — a linter that silently does not run must not be indistinguishable from one that ran and found nothing.

## [0.63.0] — 2026-08-16 — XOS-240: flywheel-ship-gate, in TypeScript, in ONE place

- `rules/flywheel-ship-gate/` — per-STEP execution gate. `campaign-preflight` gates the PLAN; this gates EXECUTION. Every in-scope surface must carry a terminal status AND a recorded URL AND that URL must resolve. "It shipped" without a URL is unfalsifiable — a surface with no URL is not shipped, it is remembered.
- **One enforcement path.** This rule briefly existed in BOTH `~/cyborg/rules/flywheel-ship-gate/` (handler.ts) and a proposed PR (HOW.py + check.py) — two paths for one slug, which the signal-pollution invariant forbids. The plugin is the shipped tier, so the cyborg copy is deleted in the same change rather than kept in sync.
- **TypeScript, not HOW.py.** P4's Three-Layer Architecture puts the invariant layer in TypeScript via Bun and bans HOW.py outright.
- **Tested for the first time.** Neither prior copy had a single test, for a gate whose whole job is to BLOCK a completion claim — an untested version can either wave through an unshipped campaign or wedge a finished one. 10 cases: happy path, pending surface, shipped-without-URL, mid-campaign WARN, missing file, no table, documented N/A omission, and a live dead-link check.

## [0.62.0] — 2026-08-16 — XOS-240: linkedin_group platform (split from PR #9)

- Group posts were validated as `linkedin_post`, whose `links_in_body: false` is a **feed-algorithm** rule. Groups do not suppress body links, and a group post without its link has no purpose — so every group post FAILED gate 1 for a non-reason. On 2026-08-16 two were published anyway under a documented override, into 112k- and 352k-member groups. A gate that is wrong trains agents to override gates by reflex, which is worse than no gate.
- Adds the `linkedin_group` platform (`links_in_body: true`), reusing the `linkedin_post` hashtag bank. SKILL.md now routes group posts to it explicitly.
- **Regression-guarded with an actual test.** PR #9 claimed this but shipped none. The load-bearing assertion is the PAIR: identical text passes as `linkedin_group` AND still fails as `linkedin_post`. Asserting only the first would pass even if the fix had disabled link checking everywhere. Also pins that groups still enforce the char limit and still reject pipe/markdown bleed, so `links_in_body:true` cannot become a blanket exemption.
- Taken as the clean half of PR #9. The other half of that PR (a `flywheel-ship-gate` rule implemented as `HOW.py`) is handled separately — it duplicated a rule already landed in cyborg and used a file type P4 bans.

## [0.61.0] — 2026-08-16 — XOS-250: the engine starts remembering (and refuses to conclude)

- Brand Amplification shipped campaigns and learned nothing. `analytics-sync-watch` only nagged that metrics were missing; nothing recorded what an asset WAS, so every campaign started from zero.
- New `lesson_store.py`: per-asset capture of attributes, outcomes AND **effort**. Effort is first-class because the stated goal is reallocating Anand's hours, and you cannot reallocate time you never recorded — impressions alone can only produce an engagement chart.
- Derived per surface: `engagements_per_hour` and `followers_per_hour` — return on effort, which is the number that turns into an hour saved.
- **The digest refuses to state a direction below 15 campaigns**, reports n every time, and says "INSUFFICIENT DATA" out loud. Campaign 12 is row one, not a finding; a prior asserted at n=1 is noise dressed as signal.
- Group impressions are excluded from headline success by default, with the exclusion explained as a hypothesis for the table to settle rather than a conclusion drawn today. The rows are still recorded.
- Attribute schema is intentionally open, so a dimension nobody has named yet is preserved rather than silently dropped.
## [0.60.0] — 2026-08-16 — XOS-249: the Draft Handoff Gate now leaves evidence

- The Draft Handoff Gate was prose in SKILL.md. On 2026-08-16 an agent produced LinkedIn copy without running it and nothing noticed; three defects that day (XOS-240, XOS-244, XOS-248) all trace to the pipeline being bypassed invisibly.
- `post_validator.py` now records every run to a ledger (`gate_ledger.py`), keyed by a sha256 of the exact copy validated. Recording is a side effect of running the validator — nothing new to remember.
- New PreToolUse hook `preflight-draft-handoff-evidence.py` runs before `LINKEDIN_CREATE_LINKED_IN_POST`, `LINKEDIN_CREATE_ARTICLE_OR_URL_SHARE` and `REDDIT_CREATE_REDDIT_POST`, and DENIES a publish whose copy has no matching validation record, naming the exact command to run.
- Deliberately hash-based, not a copy-shape heuristic: a "does this look like LinkedIn copy" detector fires on quoted examples and pasted drafts, and a gate that is usually wrong teaches everyone to ignore it (XOS-241). This has no false positives by construction.
- Fails safe in two directions, both loud: an unreadable payload is allowed (the hook will not block on its own ignorance) and `BAE_DRAFT_GATE_SKIP=1` overrides a single call.
- Normalization absorbs copy-paste noise only — line endings, trailing whitespace, collapsed blank-line runs — never edited words.
- Not covered: copy handed to a human who publishes manually. The hook sees publish calls, not handoffs.

## [0.59.0] — 2026-08-13 — Reddit pre-post viability (XOS-236)

### Added — offline Reddit viability gate
Added `reddit-prepost-viability`, a deterministic pre-draft and pre-post gate that blocks subreddits with prior removals, blocks targets outside the verified top-50 AI citation index, warns when copy reads as announcing rather than answering, blocks U+2014 em dashes, and warns on U+2013 en dashes. Every result reports all four gates and their inspectable evidence in one JSON object.

### Grounded — anonymous Reddit history fetch is unavailable
Verified on 2026-08-13 that both `www.reddit.com/user/thewhyman007/submitted.json` and `old.reddit.com/user/thewhyman007/submitted.json` return HTTP 403 anonymously. The gate makes no Reddit request; it reads supplied history or the workspace ledger and warns visibly when ledger or research evidence is missing.

## [0.58.0] — 2026-06-30 — DRAFT-safe daily quote cadence (XOS-161)

### Added — once-per-day quote draft surfacing
Added `scripts/daily-cadence.ts`, a deterministic DRAFT-only guard that reads the existing quote flywheel log, stops when a quote already has `drafted_at` on today's calendar day, and otherwise reuses the existing §1-only quote selector/draft run path.

### Added — quote flywheel daily playbook
Extended `quote-flywheel` with a "today's draft" daily mode plus human-gated optional wiring guidance for a once/day SessionStart hook or cron. No global hook is force-wired, and approval remains separate from publishing.

### Added — local-only daily telemetry
Added gated `quote_daily_surfaced` telemetry through the existing BrainTelemetryWriter pattern at `brand-amplification/telemetry/events.jsonl`. Telemetry remains local-only and disabled unless `XOS_98_TELEMETRY` is enabled.

## [0.57.0] — 2026-06-30 — draft-first screenshot cascade planner (XOS-157)

### Added — Substack to LinkedIn to spokes planner
Added `cascade-planner`, a DRAFT-first playbook for planning the screenshot cascade from a provided Substack source: LinkedIn uses the Substack screenshot and puts the Substack URL in the comment only, while X and configured spokes reuse the same screenshot and link one rung up to the LinkedIn post.

### Added — deterministic cascade plan helper
Added `scripts/cascade-plan.ts` to build the staged sequence, dependency order, link-target map, reusable screenshot reference, platform-native drafts, visual-review notes, and confidence ladder without network calls, posting transport, scheduling, or screenshot capture.

### Added — guardrail coverage
Added hermetic Bun tests for the LinkedIn-comment-to-Substack and spoke-to-LinkedIn link map, LinkedIn-before-spokes dependency ordering, one-screenshot reuse, DRAFT-only guardrails, and plain-text no-pipe rendering.

## [0.56.0] — 2026-06-30 — quote-a-day draft flywheel (XOS-153)

### Added — Naval quote-a-day flywheel
Added `quote-flywheel`, a DRAFT-first playbook that selects one §1-only quote from the cyborg quote deck, drafts a LinkedIn-native post, runs framing gates, and presents the copy for explicit approval. The MVP excludes harvest and screenshot cascades.

### Added — deterministic §1 selector, local log, and graduation helper
Added `scripts/quote-selector.ts` with configurable deck/log paths, least-recently-used rotation, 30-day default dedup, safe missing-deck skips, local JSONL draft/approval records, and a 10-approved-run graduation eligibility helper. The parser stops at the next safety-gate heading so §2 HOLD and §3 BORROWED quotes never enter the candidate set.

### Fixed — fail-closed quote deck safety boundary
Hardened the §1-only selector so drafts require a recognized §2 HOLD/patent boundary after §1, fail closed on headingless protected-section bleed, and block protected quote text across smart-quote and punctuation variants.

### Added — local-only quote telemetry
Added gated `quote_drafted` and `quote_approved` telemetry helpers that reuse the existing BAE local JSONL pattern through `brain.read()` + `brain.write()` only when `XOS_98_TELEMETRY` is enabled. No network transport or auto-post transport is introduced.

## [0.55.0] — 2026-06-28 — post-algorithm relevance reset (XOS-99)

### Added — Relevance Gate for campaign strategy
campaign-engine now gates campaigns on `relevance_score >= 70` before drafting/distribution, using the content-flywheel Post-Algorithm Reset rubric: topic-audience fit, audience specificity, and signal-over-vanity intent. Below-threshold campaigns return the largest gap plus a sharpening suggestion and do not advance.

### Added — local-only content strategy event
The Relevance Gate records `content_strategy_applied` JSONL only through `brain.write("brand-amplification/telemetry/events.jsonl", ...)`, and only when `XOS_98_TELEMETRY` is enabled. The telemetry namespace is declared in plugin metadata and brain-kernel bootstrap ACL.

### Changed — relevance over volume in the content flywheel
Added the March 2026 Post-Algorithm Reset section: fewer, sharper posts for named audiences beat volume, with engagement quality tracked as `DMs / likes`. Existing velocity guidance is preserved but reframed as a distribution input inside the right audience.

## [0.54.0] — 2026-06-09 — cleanup: dead handlers, brand rename, schema fix (XOS-9)

### Removed — 19 dead handler.ts files (P4 / signal-pollution)
All 19 rules/*/handler.ts were dead code — nothing referenced them (HOW.py is the canonical tier). Deleted (~4500 lines).

### Fixed — campaign-engine producer/consumer schema mismatch
campaign-engine now writes the canonical machine-readable campaign.json to brand-amplification/campaigns/initiatives/<initiative>/campaigns/<campaign>/campaign.json — the exact nested path campaign-dashboard reads. Previously it wrote a flat master.md the dashboard never read.

### Changed — brand rename SDE/"Career OS" → Brand Amplification / BAE
Status-line headers, abbreviations, and gate namespace references updated from the pre-2026-05-17 "social-distribution-engine"/"SDE" branding to BAE. Preserved: the literal social-distribution-engine skill/dir identifiers, and legitimate cross-plugin references to career-intelligence (e.g. the social-content-readiness-check gate). De-hardcoded golden-hour's gate-position comment.

### Note
The full flat workspace path migration (~25 files still using legacy-prefixed paths) is tracked as a separate ticket — out of scope here. Those gates are advisory-WARN; no behavior regression.

<!-- Note: 0.48.0–0.51.0 entries were not recorded at ship time (XOS-9). See git log for those commits. -->

## [0.53.0] — 2026-06-09 — gate coverage for IG/Threads/FB + fix post-publish tracker path (XOS-8)

### Fixed — Instagram / Threads / Facebook had ZERO gate coverage
Wired the `social-content-readiness-check` publish gate (tone/IP-firewall/clarity LLM judges) into instagram/threads/facebook distribution modules, mirroring the social-distribution-engine pattern. Gate lives in career-intelligence (cross-plugin call). Closes a CAMPAIGN-COMPLETENESS hole — these surfaces previously published with no structural validation.

### Fixed — post-publish campaign tracker silently dropped every URL (XOS-8)
hooks/scripts/postpublish-campaign-tracker.py had a CAMPAIGN_TRACKER path that appended a bogus "aiprojects/career-os-plugin/..." segment to the plugin root → resolved to a nonexistent path → every LinkedIn/Reddit post-publish URL-track silently dropped (fail-open exit 0). Now plugin-root-relative ($CLAUDE_PLUGIN_ROOT, else derived from script location).

## [0.52.0] — 2026-06-09 — fix stale post-extract gate globs (XOS-7, CRITICAL)

### Fixed — every per-content gate was silently skipping (campaigns shipped UNVALIDATED)
After the v0.47.0 extract from career-intelligence, BAE skills still globbed
`~/.claude/plugins/cache/xos/career-intelligence/*/...` for gates and scripts that had
MOVED into this plugin (`brand-amplification/*`). `ls -v … | tail -1` returned empty →
`python3 ""` / empty `GATE=` → the gate **silently skipped**, while the skills claimed
9–10 gates fire (CAMPAIGN-COMPLETENESS violation class). Net effect: campaigns shipped
with ZERO structural gate validation.

Repointed all stale globs `career-intelligence` → `brand-amplification` across
social-distribution-engine, linkedin-distribution-module, linkedin-groups-distribution-module,
substack-distribution-module, distribution-analytics-engine, campaign-dashboard,
brand-onboarding. Verified every fixed `ls -v … | tail -1` resolves to a real file in the
installed cache (13 gates/scripts).

**Two refs intentionally preserved / specially handled:**
- `social-content-readiness-check` (social-distribution-engine SKILL.md) stays at
  `career-intelligence` — that gate legitimately lives there (cross-plugin call). Verified
  it still resolves.
- hijack-playbook was a double-error (wrong plugin AND wrong subdir) → corrected to
  `brand-amplification/*/skills/social-distribution-engine/hijack-playbook.md`.

### Note
CHANGELOG has a gap (0.48–0.51 entries missing — tracked under XOS-9). This 0.52.0 ship
also carries the previously-unshipped 0.51.0 (brain-kernel API migration + BAE rename),
since marketplace/cache were still at 0.50.0.

## [0.47.0] — 2026-05-17 — initial extract from career-intelligence-engine v0.61.0

### Provenance
Extracted to honor the xOS-vs-xHumanOS platform split per the WIP design doc at `WIP/xOS-platform/social-distribution-product/NEXT_SESSION_HANDOFF.md`. Plugin now lives at its proper xOS scope; xTeamOS + xFamilyOS can reuse it once they ship.

### Contents at extract time
- 14 skills (master + planner + dashboard + analytics + amplification + 7 platform modules + sde-onboarding temp)
- 20 rules (9 preflight gates + 5 platform publish gates + 6 supporting gates)
- 9-gate preflight CI flow intact (campaign-schema → channel-status → surface-coverage → content-url → flywheel-sequence → visual-asset → golden-hour → estate-quality → cta-quality)
- Initiative → Campaign → Spoke hierarchy (initiative.schema.json + initiative.template.json + campaign-dashboard)

### Removed from career-intelligence-engine v0.62.0
All 14 skills + 20 rules removed from the career plugin. Mission-control routing still works via skill-name reference; the social-distribution plugin must be installed alongside career-intelligence for those routes to resolve. Both plugins share `$CAREER_HOME` env.

### Known follow-ups (v0.48.0+)
- `sde-onboarding` → rename to `persona-onboarding`, output JSON instead of MD, add Co-Dialectic persona roster as Phase 0. Then extract to brand-intelligence plugin (still bundled here for now).
- LinkedIn Groups discovery + spoke (task #23 in AGENT_STATUS).
- v1 crowdsourced signal aggregation + ghost job detection (task #29).
