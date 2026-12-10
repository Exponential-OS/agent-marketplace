---
name: ship-feature
description: "Use this skill whenever the user asks to implement, build, fix, ship, add, refactor, migrate, or change ANY code — features, bugs, plugins, skills, migrations, hooks, rules, configs, in any repo. Triggers on 'build X', 'fix Y', 'implement Z', 'ship this to <plugin>', a ticket id with code work. This is the Agentic SDLC pipeline; do NOT hand-roll `codex exec` or ad-hoc git/PR shipping — route through Stage 0 (claim), the 9 core stages, the Gate-A.5 change-manifest gate, Gate-A.7 design-review gate, Stage 5.5/5.6/5.7/5.8 quality gates, and Stage 10 (completion)."
---

## MANDATORY SCOPE

Use this skill whenever the user asks to implement, build, fix, ship, add, refactor, migrate, or change ANY code: features, bugs, plugins, skills, migrations, hooks, rules, configs, in any repo.

Runtime gate paths are plugin-local via `${CLAUDE_PLUGIN_ROOT}`. Keep invoked `bun run` rule/script paths portable; do not restore `~/cyborg` runtime invocations.

This also triggers on phrasing like "build X", "fix Y", "implement Z", "ship this to <plugin>", or a ticket id with code work. Do NOT hand-roll `codex exec` or ad-hoc git/PR shipping. Route the work through this pipeline. The only exception is a trivial single-file doc edit with no code, config, hook, rule, migration, skill, plugin, build, PR, or shipping impact.

# /ship-feature — Cost-Routed Agentic SDLC Pipeline

Trigger: `/ship-feature $ARGUMENTS`

`$ARGUMENTS` = required Linear ticket id plus feature/bug slug and repo context.
Examples: `THE-10 regen-bug`, `THE-10 regen-bug in ~/aiprojects/Adapt.ai`.

Runs Stage 0 (claim) + the 9 core stages, including the Gate-A.5 change-manifest gate, Gate-A.7 design-review gate, and Stage 5.5/5.6/5.7/5.8 quality gates, + Stage 10 (completion):
**work claim → brainstorm → spec → evals → change-manifest → design-review → worktree implementation → tests → E2E/VISUAL verification → simplify → targeted verification rerun → sandbox-install verify → cross-family review → PR → merge/deploy → publish/broadcast/ensure → completion**

Every stage whose outcome depends on WHICH tool ran must record that tool in its own receipt, at the time it runs. Stage 5.6 has three possible simplifiers and Stage 6 can lose a judge family, so both name what they used; Stage 3.5 has no alternative grader, but still records `grader` and its case counts, because a count is the difference between a pass and a pass-over-nothing — and because a stage that records nothing cannot later be shown to have run. A receipt that reads the same whichever tool ran is not reporting, it is reassuring.

---

## Cost routing

- **Claude (whale, Opus):** brainstorm, spec, eval-design, gate decisions, synthesis, catch hallucinations. Reads conclusions, never re-executes. Delegates cheap orchestration (deploy/git/poll) to a **Haiku sub-agent**, and cross-family review to the **`jury` skill** — Opus is the last resort, not the default.
- **Codex teammates:** all implementation, tests, repo investigation. Run via `codex exec ... < /dev/null` from Bash — **stdin MUST be closed or the dispatch hangs forever with no output and no timeout** (XOS-418). Parallel where independent. Codex writes ALL code.
- **Gemini/agy:** browser, smoke tests, large-file review via `agy`/Gemini. 50x cheaper. NEVER handed secrets.

Cost routing is now CODIFIED, not prose-only: `rules/cost-routing-gate` is the hard PreToolUse Edit/Write/Bash enforcement layer for fresh `/ship-feature` runs, blocking in-session source writes and deploy/poll loops in the live worktree and routing them out-of-process to `codex exec ... < /dev/null` or `claude --model haiku -p`; it complements the codi v4.34.0 advisory nudge rather than replacing it.

Note: `gemini-delegate.ts` now invokes `agy` (Antigravity, Ultra quota). Treat legacy `agly` references as migrated to `agy`.

### Model & size right-sizing (per task class)

Pick the cheapest agent + smallest model that does the job WELL. **If you're unsure which model or size fits a task, ASK the user — do not default to the whale.**

| Task class | Agent | Model / size |
|---|---|---|
| Deploy (railway up, push, poll, curl), file moves, git plumbing — needs an orchestrator to run + watch, but ZERO Opus judgment | **Haiku sub-agent** (`claude --model haiku -p` or Agent `model: haiku`) | **Haiku — ~20x cheaper than whale.** Whale NEVER babysits deploy/poll loops |
| Code implementation / tests / repo investigation | Codex (`codex exec ... < /dev/null`) | default; raise reasoning only for genuinely hard logic. **stdin MUST be closed** (XOS-418) |
| Browser-driving, prod smoke, large-file reads, media review | agy/Gemini | **Flash (Low/Medium)** — cheap, mechanical |
| E2E + VISUAL verification (Stage 5.5 screenshots, console, flows) | **Claude + agy/Gemini-vision** | **Claude owns UI/visual design-lane judgment; agy reviews the ACTUAL rendered screenshots, not diffs.** Use Playwright/dev-server; use `chrome-devtools-mcp` when authenticated state matters |
| Cross-family review / adjudication | **`jury` skill (cross/jury — the canonical cross-family reviewer)** (fish cascade → 1 tiebreaker) | Flash/nano fish first; whale only if panel escalates AND stays conflicted |
| Behavior-preserving simplify pass (Stage 5.6) | Codex / existing Claude Code **`/simplify`** skill | Quality-only: reuse/simplification/efficiency/altitude cleanups. Fall back to Codex-routed simplify only if `/simplify` is not invokable in-pipeline |
| Media generation (image/video) | agy | gemini-3-pro-image / Veo |
| UI / frontend / visual design / UX / styling / layout | **Claude (design persona — Jony Ive caliber)** | **Claude — UI is design judgment, NOT mechanical. Route UI/visual work to Claude, never Codex or agy.** |
| **Claude-native artifact authoring** — `SKILL.md` frontmatter, `hooks.json` + hook handlers, `plugin.json`/`marketplace.json`, `commands/*.md`, rule manifests, `.claude/settings.json` | **Claude** + the built-in authoring skills: `skill-creator`, `superpowers:writing-skills`, `hookify` (hook rules), `update-config` (settings/hooks/permissions), `claude-api` (model ids, params) | **Claude — these are Anthropic-specific contracts, NOT general code. Route to Claude, never Codex or agy.** A `description` field IS a skill's trigger mechanism; a hook's event name and JSON contract are exact. Codex produces plausible, well-formed, confidently WRONG versions of these — the worst failure mode, because they pass review by anyone who also does not know the contract. |
| FREQUENT structural/semantic gates (codification-verification, named-person, content/path gates — fire every Write/Edit; ambiguity/structure, not deep reasoning) | their handler's LLM judge | **Haiku** (`CYBORG_SEMANTIC_JUDGE_MODEL`, default `claude-haiku-4-5`) — cheap, high-frequency |
| Brainstorm, spec, eval-design, gates, hallucination-catch, synthesis | Claude (whale, Opus) | the only Opus-justified work |

Rule of thumb: there is almost always SOME orchestrator — the question is which size. Deterministic task (deploy, curl, git op) → **Haiku sub-agent**, never the Opus whale. Mechanical task (scroll a page, read a file, convert text) → **Flash**. Cross-family review → **reuse `jury`**, don't re-derive. Only true judgment/gating/synthesis earns Opus tokens. Ambiguous class → **ask**.

---

## Run EVERY stage as a team — `TeamCreate` + superpowers (the core orchestration)

**The default execution model for this pipeline is parallel agent teams, NOT serial single-agent work.** Each stage below is decomposable, so each stage is a candidate for **`TeamCreate`** — spin up a team for the stage's parallel work, let the teammates run concurrently, synthesize, move on. Do NOT hand-roll serial `codex exec` or run a lone subagent when a stage decomposes. Use the **superpowers** skills to run the teams:

- **`superpowers:brainstorming`** — Stage 1 design exploration.
- **`superpowers:writing-plans`** — Stage 2 spec.
- **`superpowers:subagent-driven-development`** + **`superpowers:dispatching-parallel-agents`** + **`superpowers:using-git-worktrees`** — Stage 4 parallel implementation.
- **`superpowers:test-driven-development`** — Stage 5.

Per stage, the team shape:

| Stage | TeamCreate the team as… |
|---|---|
| 1 Brainstorm | N agents each explore a DIFFERENT approach/angle → jury the approaches → synthesize the winner (+ graft best ideas from runners-up). |
| 3 Eval design | one teammate per eval dimension (happy/boundary/environmental) drafting assertions in parallel. |
| 3.5 Plugin/skill eval loop | a teammate per (prompt × {with-skill, baseline}) pair — the with-skill-vs-baseline runs ARE the team. |
| 4 Implement | decompose into INDEPENDENT workstreams; **one teammate per workstream, each in its OWN git worktree** (isolation guard), each delegating code to Codex; merge when all green. Dependent edits stay serialized within a teammate. |
| 5.5 E2E + VISUAL verification | split by route/flow/viewport when useful; Claude owns the UI/visual verdict and routes actual rendered screenshots to agy/Gemini-vision. |
| 5.6 Simplify | invoke the existing `/simplify` skill over the changed code; if unavailable, use a Codex-routed quality-only pass. Keep it behavior-preserving and discard on regression. |
| 5.7 Targeted verification rerun | Codex reruns impacted tests/lint/typecheck/build; rerun 5.5 too when simplify touched UI files. |
| 6 Cross-family review | the `jury` cascade already IS a parallel team (≥2 cross-family fish + tiebreaker) — reuse it, don't re-derive. |

Each teammate: owns its piece, works in an isolated worktree (never the shared primary checkout), reports back via SendMessage. Team-lead synthesizes. **A stage that decomposes and is run serially is a routing failure** — the parallelism is the point.

---

## Gate model

Run autonomously through reversible work. Gate A is always a human stop; Gate B is a locked merge gate whose default is autonomous merge on CI green.

- **GATE A:** human approves `docs/plans/<slug>.md` spec — STOP.
- **GATE B:** locked merge gate, not a mandatory human stop. DEFAULT = auto-merge on CI green (`gh pr merge --auto --squash`). STOP at PR for a human only when the session or ticket carries the single brake, or risk auto-applies it: **"human merge needed"** / `human-merge`. See Stage 8 for the exact locked model.
- **GATE A.5 (Change-Manifest):** between Gate A and the build — a fail-hard cross-family check that the build's Change Manifest enumerates every removal/migration the spec implies. A "replaces"-language spec with an empty `− removed`/`⚙ migrated` is BLOCKED (names the missing removal + remediation). See **Gate-A.5**.
- **GATE A.7 (Design-Reasoning Review):** between Gate-A.5 and Stage 4 — an enforced design review of the approved spec + Change Manifest. Missing/stale/RED/UNREACHABLE verdicts BLOCK Stage 4 through `rules/design-review-gate`, not prose.

Never gate reversible work. Brainstorm/spec before Gate A, and change-manifest/implementation/test/E2E-visual/simplify/rerun/review/PR between Gate A and Gate B, should run without extra interrupts unless user intent is ambiguous or data integrity is at risk.

---

## Where gates run — LOCAL, pre-PR — NOT GitHub Actions (cost + correctness invariant)

**Every quality gate in this pipeline runs LOCALLY, on the building agent's machine, BEFORE `gh pr create` — never as a GitHub Actions workflow.** This is a hard architectural rule, not a preference. It exists because the alternative was observed to fail three ways at once (2026-07): a rubber-stamp Actions "PR Readiness Gate" greened a PR whose visual review linked **404 images** (it checked *presence*, not *resolution*), PRs sat waiting async while agents forgot to tend/rebase them into a collision mess, and the Actions minutes ran the account into **paid overage**.

- **Deterministic / locally-computable gates run in-pipeline, blocking, $0:** lint, typecheck, unit + eval tests (Stage 5), E2E + visual with image-resolution + vision review (Stage 5.5), the reliability/Sonar pre-sweep (Stage 6.7), cross-family judge (Stage 6), sandbox turn-on (Stage 5.8), change-manifest/design-review (Gate-A.5/A.7). A local gate runs in the SAME turn as the build, so the agent cannot "forget" it, it costs no Actions minutes, and it can actually FETCH the artifact (an image, a URL) and assert it — it cannot be fooled by a mere reference.
- **GitHub Actions is a THIN BACKSTOP only** — reserved for what genuinely needs a clean-room: a fresh-clone build reproduction and/or a merge-queue check. **Do NOT add `.github/workflows/*` that re-run lint/types/tests/visual/sonar** — that duplicates local gates, burns quota, and runs async. If you find such a workflow, it is tech debt to remove, not extend.
- **SonarCloud runs local-first** (Stage 6.7 pre-sweep) so violations are caught BEFORE the PR; Sonar-in-CI is a backstop, never the primary catch (the 3-round-trip PR-annotation loop is the anti-pattern).
- **BANNED passing conditions.** A gate may NEVER pass on the *presence* of a thing when it can check the *substance*: "image attachment detected" ✋ (assert HTTP 200 + non-zero bytes + a vision reviewer saw the pixels), "tests file exists" ✋ (run them), "screenshot committed" ✋ (fetch + view it). Presence-not-substance is a false green — worse than no gate, because it reads as verified.

**Litmus:** "Is this gate running locally in-pipeline before the PR, and does it check the artifact's SUBSTANCE (fetch/run/view), not merely its presence? If it lives in `.github/workflows` and re-runs a local gate — delete it."

---

## Board mapping

Backlog→Design(spec)→Build(worktree `feat/<slug>`)→Review(PR+verdict)→Deploy(id)→Done(smoke GREEN)

---

## Stage 0 — Work claim

Before Spec/Gate A, parse `$ARGUMENTS` enough to identify:

- `ticket`: required Linear issue id. If absent, stop and create/find the Linear ticket first.
- `slug`: kebab-case feature/bug slug.
- `repo`: explicit repo path from args, else current repo.
- `session`: stable id for this `/ship-feature` run.
- `branch`: `feat/<slug>`.
- `worktree`: planned worktree path for Stage 4.
- `host`: current machine hostname.

**Freshness preflight (XOS-112 coupling, light only).** Before claiming work, check the installed runtime's broadcast state if it is exposed. If a broadcast says a newer REQUIRED `/ship-feature` version exists and this loaded skill/plugin version is stale, refuse to start and tell the user to reload/update before continuing. Do not build XOS-112 broadcast infrastructure here; this skill only consumes that signal when present. When shipping a new REQUIRED `/ship-feature` version, the release path should emit a `requires_reload` broadcast so old loaded agents stop cleanly.

Run the Linear claim gate and abort the whole pipeline on any non-zero exit:

```bash
bun run ${CLAUDE_PLUGIN_ROOT}/rules/sdlc-work-claim/handler.ts '{"action":"claim","ticket":"<ticket>","session":"<session>","branch":"feat/<slug>","host":"<host>","worktree":"<worktree>"}'
```

This is the cross-machine work-allocation lock. Do not continue if another live session owns the ticket. Refresh it with `action=heartbeat` at stage transitions and release it with `action=release` when abandoning the run.

**Filesystem isolation (companion to the ticket lock).** The ticket lock prevents two sessions taking the same *ticket*; it does NOT prevent two sessions colliding in the same git working copy of a SHARED repo. When this run mutates a shared brain/infra repo (default `~/cyborg`), do it from a per-session worktree, never the shared primary checkout — `git -C ~/cyborg worktree add /tmp/cyborg-<slug> -b feat/<slug> origin/main`, commit there, `push origin HEAD:main`. This is enforced by the `sdlc-worktree-isolation` PreToolUse Bash gate (`${CLAUDE_PLUGIN_ROOT}/rules/sdlc-worktree-isolation/handler.ts`), which BLOCKS mutating git ops against the shared primary checkout. Root fix (eliminate the shared primary entirely) tracked in XOS-44.

---

## Stage 1 — Brainstorm

Parse `$ARGUMENTS` into:

- `slug`: kebab-case feature/bug slug.
- `ticket`: required Linear issue id.
- `repo`: explicit repo path from args, else current repo.

**Run this via `superpowers:brainstorming`** — not a lone ad-hoc brainstorm. Explore several DISTINCT approaches/angles in parallel, jury them, and synthesize the winner (grafting the best ideas from runners-up). The brainstorm covers the smallest valuable feature slice, user impact, likely repo surfaces, risks, and rollback path.

**Brainstorm AS the domain's 0.001%-caliber persona** (co-dialectic Protocol 11), not a generic voice: UX / visual / product-design → Claude **design persona (Jony Ive caliber)**; architecture / systems → **Jeff Dean**; positioning / naming / launch → **Steve Jobs**; data / metrics → **Nate Silver**; debugging → **Linus Torvalds**. Cross-domain features → fuse personas (e.g. Ive + Jobs for a UX launch). The right expert's brainstorm beats a generic one — the same routing the cost table already mandates for UI work, applied at brainstorm time.

If the feature intent cannot be inferred from `$ARGUMENTS` + repo context, ask one clarifying question. Otherwise continue.

---

## Stage 2 — Spec

**Run this via `superpowers:writing-plans`.** Claude writes `docs/plans/<slug>.md` in the target repo using the writing-plans discipline.

A Linear ticket is required for any non-trivial change because it is the cross-machine work-claim unit. The only exception is the trivial single-file doc edit carved out in MANDATORY SCOPE.

Required sections:

```markdown
# <Feature Name>
status: design
slug: <slug>
ticket: <ticket>
repo: <repo-path>

## What
<1-3 sentences>

## Why
<user/product outcome>

## Scope
- In:
- Out:

## Acceptance criteria
<!-- EVERY criterion names the command that proves it. See the rule below. -->
- [ ] <specific, observable criterion>
      verify: `<exact command>` → <the output that proves it>

## Unverifiable criteria
<!-- Criteria that genuinely cannot be reduced to a command (taste, tone, "does this feel
     right"). Listing one here is allowed. Hiding one above is not. These are what a human
     actually has to look at, and keeping them in their own short list is what makes the
     human review small instead of a full re-read of the diff. -->
- [ ] <criterion> — needs a human because <why no command can decide it>

## Rollback
<how to undo safely>
```

### Every acceptance criterion carries its own proof (XOS-351)

The `verify:` line is mandatory. A criterion with no command is not a criterion, it is a
hope — and it is exactly what forces a human to re-read the diff at merge time, which is
how review became the bottleneck rather than the build.

This replaces the old separate `## Test plan` section. A parallel list of tests does not
tell you *which* criterion each test proves, so nothing catches a criterion that no test
covers. Pairing them makes that gap structural instead of a judgement call.

**Why this is load-bearing now:** Gate B defaults to auto-merge, so for most work these
commands are the only thing standing between the spec and `main`. That is the intended
trade — review moves from the end (serial, expensive) to the front (cheap, parallel) — but
it only holds if the commands are real. Two consequences:

- **A gate whose green verdict replaces a human must be mutation-tested** — shown to
  REJECT a known-bad input, not just to accept a good one. Every guard written in this
  workspace that was not mutation-tested turned out to be vacuous, including one that
  reported OK on a catalog shipping two empty packages. See
  `cyborg/best-practices/gate-authoring.md`.
- **Prefer a command that fetches and asserts the artifact** over one that checks a
  reference to it. A readiness gate once greened a PR whose visual review linked 404
  images because it checked presence, not resolution.

Reasoning validation, when warranted, is covered by the cross-family jury (Stage 6).

**GATE A — STOP:** present the spec path and ask for human approval before proceeding.

Gate A is the load-bearing human gate in this pipeline, and more so than it used to be.
Approving a spec whose criteria have no `verify:` commands is approving a promise that
someone will check later — which, with auto-merge on, means nobody does.

---

## Stage 3 — Eval / acceptance criteria up front

After Gate A approval, Claude tightens the acceptance criteria and eval plan before any code is written.

Output for Codex:

- exact tests/evals to add or run
- expected pass/fail signals
- manual smoke path if automated coverage is insufficient
- files/areas likely in scope

Claude does not implement.

---

## Stage 3.5 — Plugin / Skill eval loop (agent team) — CONDITIONAL

**Fires ONLY when the target is a plugin or a skill** (new or improved SKILL.md, a co-dialectic/career-intelligence/xos plugin skill, etc.). For plain code/bug/config work, skip to Stage 4.

A skill that isn't proven to beat baseline is unshipped quality. **Two mechanisms, both required, because they answer different questions.**

### 3.5a — `claude plugin eval` (the official grader; run FIRST)

Claude Code ships a plugin evaluator and we were not using it. Verified 2026-12-10:

```
$ claude plugin eval --help
  eval [target]   Run eval cases (<eval dir>/**/case.yaml or prompt.md +
                  graders/*.md; the eval dir is evals/ unless --eval-dir or the
                  manifest says otherwise) against a plugin and report scored
                  results. Target is a path, a plugin name, or plugin@marketplace.
```

At that date, `evals/` directories across our repos: prompt-engineering-in-action **0**, xos **0**, career-intelligence-engine **0**, agent-marketplace **0**. No manifest declared an eval dir. Every plugin we ship has been evaluated only by bespoke per-ticket loops that leave nothing behind.

So a plugin or skill change lands `evals/<case>/case.yaml` (or `prompt.md` + `graders/*.md`) **committed in the repo**. The official format's value is PERSISTENCE: a per-ticket agent-team comparison evaporates when the ticket closes, which is why months of skill work produced zero regression coverage. Tracked in XOS-459.

**At 3.5 the cases must FAIL. That is the whole point of running them here.**

Two jury passes over this stage killed two different versions of one mistake, and the second was mine twice over:

- v1 said `claude plugin eval <plugin>@<marketplace>` — which resolves to the **published** plugin, so it would score the already-shipped version and report green while the branch went unevaluated.
- v2 "fixed" that by targeting the worktree path. Same bug in a new costume: **at Stage 3.5 nothing has been built yet**, so the worktree still holds the OLD plugin. It would score the old code again, and report green again.

There is no way to score a candidate that does not exist. So invert the assertion — this is red-green from Stage 5's TDD discipline, applied to evals:

```
# BEFORE the build. Cases must FAIL against the unmodified plugin.
claude plugin eval ./plugins/<scope>/<plugin> --eval-dir ./plugins/<scope>/<plugin>/evals
```

| at | expected | meaning |
| -- | -- | -- |
| **3.5a** (pre-build) | **RED** | the cases discriminate — they detect the absence of the thing being built |
| **5.7** (post-build) | **GREEN** | the implementation satisfies them |

**RED applies to the NEW cases only. The existing suite must stay GREEN.** A jury flag, and it would have broken the entire point of persisting cases: once `evals/` accumulates regression cases from earlier tickets, demanding a blanket RED would mean demanding that prior coverage fail. Two separate assertions:

| set | at 3.5a (pre-build) | at 5.7 (post-build) |
| -- | -- | -- |
| cases this ticket ADDS | **RED** — they must detect the absence of the thing being built | **GREEN** |
| cases already in `evals/` | **GREEN** — a new ticket must not start by breaking prior coverage | **GREEN** |

A pre-build RED on the existing suite is not a discriminating case, it is a regression you have not noticed yet, and it must block before any code is written.


⛔ **This receipt is SPECIFIED here and ENFORCED nowhere yet.** `[NOT CODIFIED — owner: cyborg, ETA: 2026-12-24]`

Six cross-family jury passes over this stage found twenty-nine real defects, and the last two rounds were almost entirely schema precision: an enum spelled two ways, one field carrying two independent axes, a count standing in for case identity. That is not a sign the spec needs a seventh round of wording. It is the OBJECTIVE-CODIFICATION invariant arriving on schedule — *prose amplifies variance; code collapses it to zero* — and a machine-checkable contract written in a markdown table will keep drifting from itself because nothing executes it.

So the honest state, rather than a seventh pass pretending otherwise: the table below is the **intended** contract and an agent should follow it, but the enforcement primitive is a `ship-feature-eval-gate` rule — a JSON schema for the receipt plus a handler that validates it and BLOCKS Stage 4 / PR — and that rule does not exist. Until it does, this gate is an instruction to a reader, which is the category of thing XOS-456 spent a day proving does not fire. Tracked in XOS-460.

**ONE RECEIPT, BOTH RUNS — the single source of truth for 3.5a and 5.7.**

Five jury passes kept finding the same shape of bug in this stage: a condition stated in one place, contradicted or not carried in another. The cause was prose describing a contract instead of a contract. So the contract is a table, both stages read this table and nothing else, and every field is present at both runs:

| field | 3.5a (pre-build) | 5.7 (post-build) |
| -- | -- | -- |
| `grader` | `claude-plugin-eval` | same |
| `base_rev` | the SHA 3.5a ran against | **the same SHA** |
| `pre_build` | `ran` · `skipped_no_target` | — (3.5a's own fact; see below) |
| `cases_total` | every case the eval dir resolved | **equal to 3.5a's**, unless `pre_build: skipped_no_target` |
| `cases_new` | cases this ticket adds, relative to `base_rev` | same `k`, unless `pre_build: skipped_no_target` |
| `suite_digest` | sha256 of ALL resolved case files **and** any shared graders | **must equal 3.5a's**, unless `pre_build: skipped_no_target` |
| `new_result` | **RED** | **GREEN** |
| `existing_result` | **GREEN**, or `na_empty_set` when `n == k` | same rule |
| `red_cause` | `assertion_failure` | `na` |
| `applicability_3_5a` | `required` · `waived_<who>` | carried forward verbatim |
| `applicability_3_5b` | `required` · `na_no_prompt_surface` · `waived_<who>` | carried forward verbatim |
| `baseline_delta_3_5b` | the measured with-skill-minus-baseline pass-rate, or `na` | re-measured, still **> 0** |

**`pre_build` is a separate axis from applicability, and that is the fix for the one contradiction all three judges found.** A brand-new plugin has no directory to evaluate, so 3.5a cannot run — but that is a fact about *timing*, not about whether the gate applies. Encoding it as `applicability_3_5a: na_new_plugin` made it carry forward verbatim (per the table) while also needing not to (per 5.7), and the zeroing rule then set its counts to `0` and its digest to `na` while 5.7 demanded both nonzero and matching. Three mutually impossible rules for one case. `pre_build: skipped_no_target` belongs to 3.5a alone, never carries forward, and releases 5.7 from the equality checks it cannot satisfy — while `applicability_3_5a` stays `required`, so **5.7 is still the gate** and a new plugin cannot ship with its evals unrun.

**`cases_total` must be EQUAL at both runs, not "same or more".** A judge caught that "same or more" is mathematically impossible with a fixed `base_rev` and a constant `cases_new`: any case added after 3.5a would be new relative to that SHA, so it would have to appear in `cases_new` too, which must stay `k`. Cases added mid-ticket mean re-running 3.5a to re-establish the baseline, not quietly growing the total.

**`suite_digest` covers the whole suite, not just the new cases.** Replaces the earlier `case_digest`, because a judge pointed out it protected only new-case contents — existing regression cases and shared graders could be weakened between runs without violating it, which reopens the exact cheat the digest exists to close.

**3.5b has its own fields now.** The receipt claimed to cover both halves while carrying only 3.5a's, so a zeroing rule for "a skipped half" had nothing to zero. `baseline_delta_3_5b` records the measured advantage and must not regress at 5.7.

**Each half owns specific fields, so a waiver zeroes an unambiguous set.** 3.5a owns `pre_build`, `cases_total`, `cases_new`, `new_result`, `existing_result`, `red_cause`, `suite_digest`. 3.5b owns `baseline_delta_3_5b`. `grader`, `base_rev` and both `applicability_*` fields are shared and are **always** populated — a waiver never blanks the record of who waived what, against which revision.

**When a half is `waived_<who>` or `na_no_prompt_surface`**, that half's own fields read `na` and its counts read `0` — never blank, and never a plausible-looking number. A skipped run that leaves `cases_total` empty is indistinguishable from a run that found nothing, which is the whole failure mode this receipt exists to make visible.

**Two limits this receipt does NOT close, named rather than papered over.** Both were raised by judges and both are properly the handler's job (XOS-460), not more table:

1. **`suite_digest` freezes the suite only BETWEEN runs.** A case or shared grader weakened *before* 3.5a is never detected, because 3.5a is where the baseline is taken. Closing it needs the digest compared against `base_rev`'s committed suite, which is a git read a handler can do and a markdown table cannot.
2. **`baseline_delta_3_5b` is a pass-rate number with no provenance** — no case identities, sample count, baseline version or grading criteria travel with it. A non-regression check on a bare number is weak, and strengthening it means a structured result object, which is again the handler.

Treat a green 3.5 receipt as evidence about what it measures and nothing more. That is a smaller claim than this stage made in its first six drafts, and it is the true one.

**FAIL conditions, at both runs, subject to `applicability_*` and `pre_build`:**
`cases_total == 0` · `cases_new == 0` · `new_result` not the value its column requires · `existing_result == RED` · `red_cause != assertion_failure` at 3.5a · `suite_digest` mismatch · **`baseline_delta_3_5b <= 0`**.

A judge caught that checking only "regressed" let a skill that **ties** baseline pass — and a tie is the definitive evidence that the skill earns nothing. `> 0` is the condition; "did not regress" was never the bar.

⚠ **At least ONE new case must be RED. The others may pass, and that is fine.** Two jury passes were needed to get this right, because I first wrote that any pre-build-passing case is "decoration" and then, after being corrected, left that word standing a few paragraphs from the permission that contradicts it.

The correct rule: supplemental regression and boundary cases added alongside a feature can legitimately pass before the feature exists, and they are worth having. What must not happen is a ticket adding `k` cases where **none** of them detects the absence of the thing being built — that is the pass-over-nothing this stage exists to stop. So `new_result: RED` means *at least one new case fails pre-build*, never *all of them do*. Demanding all would push authors to stop writing boundary cases, which is the opposite of the goal.

**A brand-new plugin has no pre-build target, and that is not a RED.** `claude plugin eval ./plugins/<scope>/<plugin>` fails outright when the directory and manifest do not exist yet, which is normal for a new plugin and would otherwise surface as `red_cause: missing_target` — a broken invocation reporting success at being broken. Record `pre_build: skipped_no_target`, leave `applicability_3_5a: required`, and **Stage 5.7 is the gate**: the cases must still be authored at 3.5 and must go green at 5.7. `pre_build` describes 3.5a's run, not the gate's applicability — so it never *promotes* a half to skipped the way an `applicability_*` value would, but **5.7 does read it**, because 5.7 needs to know whether an earlier run exists to compare against. A judge flagged the earlier "never carries forward" as making that value unreachable at exactly the moment it is needed; it is retained in the receipt and read, just never treated as an exemption.

`--help` states the eval dir is `evals/` "unless `--eval-dir` or the manifest says otherwise", and says nothing about resolving for one plugin inside a monorepo — so pass `--eval-dir` explicitly rather than trusting discovery. Exit 0 with zero cases discovered is green-on-nothing, and a monorepo path that silently resolves no `evals/` produces exactly that.

### 3.5b — with-skill vs baseline (the agent team; keeps answering what 3.5a cannot)

`claude plugin eval` scores a plugin against cases. It does not answer *"is the user better off with this skill than without it"* — that needs the same prompt run both ways. So keep the team loop for the delta (this work is inherently parallel — that is the point).

⚠ **What "with-skill" means before the build, which a jury flag found undefined.** The loop needs a candidate to run, and at 3.5 none is built. So the with-skill arm runs **the drafted SKILL.md text** — a skill is largely prompt, so its draft IS a runnable candidate in a way that a drafted TypeScript change is not. That is the loop's reach and its limit: it iterates the skill's INSTRUCTIONS against baseline, which is genuinely what Stage 3.5 should be shaping. It says nothing about hooks, scripts or handlers that ship alongside, and the Stage-5.7 rerun is what covers those. **When the artifact has no prompt-shaped surface to run (a pure hooks/scripts change), 3.5b does not apply — skip it explicitly and say so in the receipt rather than reporting a pass.**

1. Write 2–3 realistic test prompts a real user would say.
2. **Spawn a Claude agent team** — for each test prompt, a **with-skill** subagent and a **baseline** subagent (no skill / previous version), launched in the SAME turn (parallel, not serial). This is the agent-team work; do NOT serialize it.
3. Grade each run against assertions → `grading.json`; aggregate → `benchmark.json` (pass-rate, time, tokens, delta vs baseline).
4. Generate the eval-viewer and present results to the human; collect feedback.
5. Iterate the skill until it beats baseline on the discriminating evals. The loop closes when with-skill clearly wins, not at first draft.

**Gate (FAIL-HARD), with its one exemption carried through rather than contradicted.** **3.5a blocks STAGE 4 (the build); 3.5b and the 5.7 rerun block PR/Gate B.** A jury pass caught this gate naming only PR/Gate B while 3.5a's own text said it must block before any code is written — two different gates for two different facts, now said once. A plugin/skill does not proceed past those points until:

**Both halves must independently clear. A waiver covers the half it names and nothing else.**

| half | must be | blocks |
| -- | -- | -- |
| **3.5a** | receipt conditions satisfied, **or** `pre_build: skipped_no_target` with 5.7 as the gate, **or** `applicability_3_5a: waived_<who>` | **Stage 4** (the build) |
| **3.5b** | beats baseline (`baseline_delta_3_5b > 0`), **or** `applicability_3_5b: na_no_prompt_surface`, **or** `applicability_3_5b: waived_<who>` | **PR / Gate B** |

A judge caught the previous phrasing — "3.5a … and 3.5b … or the human waives either" — parsing as `(3.5a AND 3.5b) OR waiver`, so **waiving 3.5b would have bypassed 3.5a entirely.** A waiver is per-half, recorded in that half's own `applicability_*` field with who granted it, and it says nothing about the other half. Each row above blocks a different gate, so one cannot stand in for the other.

A jury pass caught this gate demanding both halves unconditionally while 3.5b two sections above granted an exemption — making the exemption unreachable, which is worse than not having written it: a reader follows it, the gate rejects them, and the rule loses authority. An exemption that the gate does not know about is not an exemption.

⚠ **Stage 3.5 runs BEFORE the build, so it cannot say anything about the shipped code — and it does not claim to.** Also a jury catch, twice: an earlier draft of this paragraph said 3.5 "scores the design and produces green", which contradicts the RED requirement two sections up. It does not produce green. What 3.5 establishes is that the cases **discriminate** (new ones RED) and that nothing is already broken (existing ones GREEN). **Stage 5.7 is the only run that produces evidence about the implementation.** A pre-implementation pass treated as post-implementation evidence is a receipt for work that had not happened yet. Reference: `claude plugin eval --help`, the skill-creator skill + `eval-viewer/generate_review.py`.

A waiver is a decision someone makes out loud, not a stage that quietly reported green because no cases existed to run. **An empty `evals/` directory is a FAIL, never a pass** — zero cases scoring 100% is the purest form of a check whose failure is indistinguishable from success.

---

## Gate-A.5 — Change-Manifest gate (spec → build)

Runs after Gate A (spec approved) and Stage 3.5, BEFORE Stage 4 (Codex build). FAIL-HARD.

**Why:** LLM builders are structurally biased toward additive, visible output — an "add" is a rewarded diff; a "remove/migrate" is invisible work with no forcing function, so it silently drops. When a spec says "X **replaces / supersedes / instead of / deprecates** Y," the build ships X but omits the deletion/migration of Y; nothing fails, so duplicate/dead surfaces reach prod and are caught only by the human at review — the exact QA-tax this pipeline exists to remove. A required removal slot flips an omitted removal from an unknown-unknown into a checkable contradiction at the cheapest point (plan-time, pre-code) and collapses the interpretation variance of "replaces" to zero.

**The manifest.** Before any code is written, Claude (team-lead, from the Stage 3 scope) emits a file-level **Change Manifest** — every intended change in four required buckets, plus pseudocode for non-trivial logic:

```
+ added     <path>          — new file / symbol
~ modified  <path>          — edited in place
− removed   <path|symbol>   — deleted / stops rendering / dead-code excised
⚙ migrated  <from> → <to>   — moved / renamed / replaced; old path retired
```

Every bucket MUST be present. An empty bucket is written explicitly as `− removed: (none)` so an omission is a stated claim, never a silent gap.

**BLOCK contract (fail-hard).** A cross-family **jury** (the Stage 6 harness, run early here) checks the manifest against the approved spec:

- If the spec uses "replaces / supersedes / instead of / deprecates / retires / migrates" (or a clear synonym) about an EXISTING surface, AND both the `− removed` and `⚙ migrated` buckets fail to account for that surface → **BLOCK**. The error MUST name (a) the spec sentence implying a removal, (b) the unaccounted surface, and (c) the remediation ("add the `− removed` / `⚙ migrated` entry for <surface>, or amend the spec to state the old surface stays").
- FAIL-HARD: on BLOCK the pipeline does not advance to Stage 4. Judge unreachable ⇒ treat as BLOCK (no silent skip), same contract as the Stage 6 fish-required gate.

**Output.** The approved Change Manifest is appended to `docs/plans/<slug>.md` under `## Change manifest` and handed to Stage 4 as the authoritative build scope: Codex builds exactly the manifest; Stage 5.5/6 verify nothing outside it changed and every `− removed` surface is actually gone.

---

## Gate-A.7 — Design-Reasoning Review (Fable persona-jury)

Runs after Gate-A.5 and before Stage 4. This is the design-time twin of Gate-A.5 and Stage 6: A.5 checks that removals/migrations are accounted for, Stage 6 reviews built code, and A.7 reviews the spec + Change Manifest reasoning where most defects are born.

**Stakes routing.** T0/T1 mechanical changes may skip only when the author affirmatively claims the change is mechanical. Put this exact, case-sensitive, unindented standalone line in the `## Change manifest` section (inside or outside its fenced block):

```text
I claim this change is mechanical-only.
```

No leading/trailing spaces, prefixes, or quotes are accepted. Merely documenting or quoting the sentence in prose does not claim it. Object manifests have no claim position and require review. Use the claim only for genuinely mechanical work: it is a reviewable assertion, not verification against a diff. No claim means review (`blockedBy: no_mechanical_claim`), including older specs; no migration is needed.

The claim is necessary, NEVER sufficient: the existing guards still require at most five files, no declared public surface or behavior change, at least one listed path, and all paths in the mechanical allowlist. Never skip because the orchestrator self-declared a low tier. T2 runs the Fable reviewer alone. T3+ adds a cross-family reviewer when available; if unavailable, the verdict records `cross_family: unavailable`.

**Verdicts.** `GREEN` proceeds. `YELLOW` proceeds only when adjustments are Class A, or when any Class-B finding is left unapplied and Stage 4 builds the original reviewed spec. Class A is additive/clarifying with no scope, behavior, or DoD change. Class B changes scope, removes/alters a requirement, or changes user-visible behavior/DoD; it is never auto-applied and goes to Gate B for human judgment. `RED` stops. Max two RED cycles: scoped re-review asks only whether prior findings were addressed; a second RED writes escalation and parks the run.

**Enforcement.** Run `bun run ${CLAUDE_PLUGIN_ROOT}/skills/ship-feature/design-review/run.ts docs/plans/<slug>.md` using the Bash tool with explicit `timeout: 600000` (above the gate’s 540_000ms total budget): the tool default is 120_000ms, below the measured reviewer workload, and an outer kill writes no sidecar. Run this before any Stage-4 `codex exec` or `git worktree add ... -b feat/*`. The sidecar `docs/plans/<slug>.design-review.json` is the machine-checked artifact. `rules/design-review-gate` FAIL-HARD blocks Stage 4 when the sidecar is missing, stale by `spec_sha256`, RED, UNREACHABLE, or records an applied Class-B adjustment. Activation is human-gated like `ship-feature-gate`: the handler enforces this contract when invoked (and when a human wires it as a PreToolUse hook in `~/.claude/settings.json`); the run.ts + gate invocation above is the operative path until then.

**Fails closed (the XOS-56 fix).** The earlier reasoning gate (XOS-48) was removed (XOS-56/59) because it fail-OPENED when `claude-fable-5` was unavailable — a gate that silently passes is worse than none. This gate FAILS CLOSED: if the reviewer CLI is unreachable or returns unparseable output, run.ts records `UNREACHABLE`, which BLOCKS Stage 4. Reintroducing `claude-fable-5` is safe precisely because an unavailable model now blocks instead of waving work through.

---

## Stage 4 — Implement in git worktree (as a TEAM)

**This stage is `TeamCreate` work by default — run it via `superpowers:subagent-driven-development` + `superpowers:dispatching-parallel-agents`.** Decompose the change into INDEPENDENT workstreams; spin up an implementation team with **one teammate per workstream, each in its OWN git worktree** (`superpowers:using-git-worktrees` — never the shared primary checkout). Each teammate delegates the actual code to Codex (`codex exec ... < /dev/null` — see the non-negotiables below; an inherited stdin hangs the dispatch silently and indefinitely). Dependent edits stay serialized inside one teammate. Merge when all workstreams are green. Running independent workstreams SERIALLY here is the exact failure this skill exists to prevent.

**Route by SHIPPED-ARTIFACT-CLASS before dispatching** — the same classification Stage 5.8 and Stage 9 already use, so the three stages cannot drift into different definitions of one concept. Build was the only artifact-blind stage; it no longer is.

- **Claude-native surfaces → CLAUDE, never Codex.** `**/SKILL.md`, `**/hooks.json` and hook handlers, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `commands/*.md`, `rules/*/manifest.json` and rule handler contracts, `.claude/settings.json`. Use the built-in authoring skills rather than freehand: `skill-creator` and `superpowers:writing-skills` for skills, `hookify` for hook rules, `update-config` for settings/hooks/permissions, `claude-api` for model ids and params.
- **Everything else → Codex, unchanged.** Ordinary implementation code is still Codex work, *including* ordinary TypeScript that happens to live inside a plugin repo. Cost routing is narrowed by exception here, not abandoned.

**Granularity is the FILE.** The common case is one ticket touching both — a plugin change usually edits a `SKILL.md` AND handler TypeScript. Split the workstream by surface and route each half: Claude authors the Claude-native files, Codex the rest, in the same run. Do NOT send a whole mixed ticket to one side; whole-ticket routing is what made this stage artifact-blind in the first place. **A file that mixes a Claude Code contract with ordinary logic — a hook handler is the usual case — goes to CLAUDE whole.** Do not try to split one file between two agents: there is no sane way to say who authors which region, in what order, or who owns the merge, and a rule nobody can execute is not a rule. The tie goes to Claude because the two mistakes are not symmetric — a wrong contract fails SILENTLY at activation, while wrong logic fails LOUDLY in tests.

**The boundary is the CONTRACT, not the file extension.** A hook handler is TypeScript and still Claude-native, because its stdin/stdout shape, its exit-code semantics and its blocking behaviour are Claude Code contracts. The test is portability, not language:

> **Would this file be identical if Claude Code did not exist?**
> **Yes** → ordinary code → **Codex.** `design-review/run.ts` is a reviewer that shells out to a CLI; it would look the same anywhere.
> **No** → it declares or implements a Claude Code contract → **Claude.** Frontmatter, manifest schema, hook I/O shape, exit-code semantics, trigger strings.

A handler's *contract surface* is what makes the whole FILE classify as Claude-native, even when most of the logic inside it is ordinary. The seam explains the CLASSIFICATION; it is not a routing split. Pure library code the handler imports is a separate file and classifies on its own.

**The list above is not exhaustive and must not be read as such** (Rumsfeld Matrix: an exhaustive list is the bug). It also covers agent definitions (`agents/*.md`, `.claude/agents/*.md` — frontmatter `model`/`tools`/`description`-as-trigger), output-style files, and `CLAUDE.md` / memory rule files. Any new Anthropic-specific surface is Claude-native on arrival without this list being edited first.

**Litmus:** "If this file is wrong, does it fail because the LOGIC is wrong, or because a Claude Code CONTRACT was mis-stated?" Contract → Claude. Logic → Codex. When genuinely ambiguous, treat it as Claude-native: a wrong contract fails SILENTLY at activation, while wrong logic fails LOUDLY in tests — so the asymmetry of the two mistakes decides the tie.

Subject to that routing, Codex owns repo investigation and code changes (the teammates route to it):

```bash
# each teammate, in its own worktree:
git -C <repo> worktree add /tmp/<repo>-<workstream> -b feat/<slug>-<workstream> origin/main
```

Claude reads Codex conclusions and diffs only; Claude (team-lead) never re-executes implementation work — it decomposes, dispatches the team, and synthesizes.

Use Codex for:

- code investigation
- implementation
- migrations/config changes
- tests and fixtures
- local verification

Claude reads Codex conclusions and diffs only; Claude never re-executes implementation work.

**Codex invocation — stdin, write-sandbox, effort-ladder, completion guarantee (XOS-221, XOS-418, foundation-first).** The build agent is Stage 4's load-bearing block; a silent partial build undermines the whole pipeline. Four non-negotiables:
- **`< /dev/null` on EVERY `codex exec` — the one that fails silently (XOS-418).** `codex exec` reads stdin even when the prompt is passed as an argument; its literal first line is `Reading additional input from stdin...`. Dispatched from a background Bash call with stdin inherited, it waits on a pipe that never closes: alive, 0% CPU, zero output, **and it never times out.** Measured: one dispatch sat **10h45m** on a 39-byte log before a human noticed. An unattended overnight run produces nothing and reports fine. Close stdin and it completes normally.
  - **Do NOT add `--skip-git-repo-check` to "fix" this.** It is a different check and it is not the problem. The discriminator is git-repo presence, not path: a `git worktree add` target satisfies the check on its own, including under `/tmp`; only a directory that is *not a repo* refuses. Adding the flag everywhere would globally disable a safety mechanism, forever, to fix a symptom something else produced — and everything would appear to work afterwards. Verified independently by two sessions, including the non-repo negative case.
  - **Do NOT build a stall detector that greps for the stdin line.** That line is printed by **every** run, healthy ones included — a 255KB successful build and a 39-byte dead one are indistinguishable by that string. Such a detector fires on 100% of successful builds, gets disabled within a day, and then nothing watches for the real hang. The discriminator is **absence of output growth** after the line. With `< /dev/null` in place no watchdog is needed; the watchdog was always the workaround.
- **`codex exec --sandbox workspace-write ... < /dev/null`** — codex `exec` defaults to a READ-ONLY sandbox, so a builder without this flag plans, tries to `apply_patch`, hits "writing is blocked by read-only sandbox," and stops with no edits. The builder MUST get `workspace-write`. (Judge/review lanes stay `read-only` — a reviewer must not write the workspace it reviews.)
- **Model + effort by the resilience rule** (see the universal model-routing principle): inherit codex's config model (`gpt-5.6-sol`; NEVER `gpt-5.6-codex` — API-only, rejected on ChatGPT accounts), pass `-c model_reasoning_effort=high`, and on an "at capacity" error step DOWN a tier (high→medium→low); on a `400 … Supported values are […]` parse+retry. Do not pin `ultra`/`xhigh` — the top tiers are capacity-walled.
- **The orchestrator VERIFIES completion — never trusts "launched."** A build agent that fires a background task and returns "launched," or returns partial work, is NOT done. After it returns, the orchestrator confirms the acceptance criteria against the worktree: the requested changes are actually present (non-empty diff + targeted greps for each required edit) AND `bun build`/typecheck is clean. Incomplete → resume or re-dispatch; do not advance to Stage 5 on an unverified build. (Amendment D's "never open-and-wander," applied to the builder — see XOS-221.)

**XL-staged build mode — optional path for large changes (XOS-218 amendment A).** Single-dispatch is the default for normal tickets. Trigger XL mode when ANY holds: predicted diff > ~1,200 lines · > 15 files · spec carries > 5 fold-ins/themes · a governing-principle "apply to ALL X" scope. In XL mode, decompose into 2–4 staged Codex dispatches **on ONE branch**, each stage a coherent architectural layer (canonical order: skeleton/IA → shared primitives → per-surface wiring/polish). Between stages the **ORCHESTRATOR (not the builder)** runs the affected suites + targeted greps and commits the stage; a stage that fails verification is re-dispatched before the next begins. This catches inter-stage drift at commit boundaries that a single mega-dispatch would entangle (observed on a 44-file, +3,133/−1,170 ticket). **Litmus:** "Could a wrong decision in part 1 silently invalidate part 3? If yes, stage it. If no, one dispatch."

---

## Stage 5 — Tests + evals green

**Run this via `superpowers:test-driven-development`** (spec → tests → implementation → green). Codex runs the Stage 3 test plan in the worktree under TDD discipline.

Required:

- automated tests green
- acceptance evals green
- lint/typecheck/build green when present
- no unrelated changes

Any failure returns to Stage 4 until green.

---

## Stage 5.5 — E2E + VISUAL verification — CONDITIONAL

Run this after Stage 5 is green and before Stage 6 review.

Trigger:

- **Required** when the change touches frontend, UI, styles, routes, visual assets, browser-visible behavior, or UI/manual-smoke acceptance criteria.
- **Backend-only** changes skip as `not_applicable`, with evidence: files touched plus why no browser-visible behavior or UI acceptance criteria were affected.
- **Plugin/CLI products with no web UI** degrade to CLI-output/render verification: run representative commands at narrow and standard terminal widths, then assert no stack traces, broken tables, clipped output, or missing/incorrect help text.

Tools:

- **Web UI:** run the branch on a LOCAL dev/preview server in the worktree (`npm run dev` -> localhost, or equivalent); never verify local changes on prod. Use Playwright against local dev, authenticating in-process with test credentials from the repo's local secret store or credential provider; NEVER echo/log the password. Use the skill-creator eval/benchmark + Playwright harness to drive critical flows and screenshots at desktop width `1440` and mobile width `375`; use `chrome-devtools-mcp` / authenticated Chrome on port `9222` when browser state matters. Do not pass secrets to external reviewers.
- **Web UI visual verdict:** send ACTUAL rendered screenshots to the cross-family `jury` with domain personas (`--persona "Steve Jobs" --persona "Jony Ive"` for UX/visual; XOS-124), plus `agy`/Gemini-vision when useful. Claude owns the final visual verdict.
- **Plugin/CLI (no web UI):** run representative commands/flows at narrow and standard terminal widths; capture stdout/stderr; optionally capture a terminal screenshot for `agy`/Gemini-vision if visual review is useful. Do not pass secrets.
- **Sensorium routing:** visual/UI e2e is a sensorium faculty headless agents lack; route it to an organ-with-eyes (authenticated browser session, `chrome-devtools-mcp` on port `9222`, or the human). Do not ask a headless agent to "verify visually"; it will fake it. The CLI path can stay with the running session.

Web UI process:

- Dogfood the real customer path: real UI + real flow + real auth (E2E user) + real data. Verification via direct-DB / `tsx` / service-role scripts, component-isolation render, or standalone demo harness does not count.
- Capture the local Playwright run: assertions, console state, screenshots, and skill-creator eval/benchmark result.
- Attach screenshots the proven-reliable way for a PRIVATE repo: commit the PNGs to the tracked `docs/verify/<ticket>/*.png` path (desktop ~1280 + mobile ~390) and push to the PR branch — committed PNGs RENDER in the PR's "Files changed" tab, which is the guaranteed proof a viewer can see in one click. (Repo `.gitignore` typically ignores loose screenshots but ALLOWS `docs/verify/` — commit to that tracked path.) Then add a PR comment listing each committed screenshot and what it shows. Do NOT rely on `raw.githubusercontent...` / release-download asset URLs (they 404 for a viewer on a private repo) or on inline-in-description `github.com/user-attachments/...` assets (those need a GitHub web-UI drag-drop or an undocumented upload API — not reliably scriptable by a cell).

**⛔ Visual proof MUST RESOLVE + be SEEN — the anti-404, anti-rubber-stamp gate (XOS-218 amendment C).** A visual gate that passes on "image attachment detected" is a false green — the exact failure observed 2026-07 (a GitHub Actions "PR Readiness Gate" greened a PR whose visual links were 404). Presence of a markdown image link is NOT proof. This gate FAIL-HARDs unless BOTH hold, checked LOCALLY before `gh pr create`:
  1. **Every visual proof resolves.** For each screenshot the PR will reference, assert it exists as a committed blob on the branch AND renders — verify the file is a non-zero, viewable image asset that actually decodes at its `docs/verify/<ticket>/` path (`test -s` + a `file`/magic-byte image-type check; a committed PNG is the common case, but any real image the reviewer can view — PNG/JPEG/WebP/SVG — satisfies the intent), and if any URL form is used, `curl -sI` it and assert `HTTP 200` + non-zero `content-length`. Any 404 / zero-byte / non-decoding / missing file ⇒ `FAIL` (fix the path, re-commit, re-verify) — never open the PR with an unresolved image.
  2. **A vision-capable reviewer SAW the pixels.** "attachment detected" / "screenshot committed" are BANNED as passing conditions. A vision reviewer (`agy`/Gemini-vision, GPT-4V, or the human) must look at the exact rendered pixels of every changed surface and return a verdict. Self-attestation by a headless agent does not count (sensorium routing, above).
  Emit a **visual-review receipt** carried into the PR body: for each surface — committed path · resolves(200/valid-image)=yes · vision-reviewer(model/human)=<who> · verdict. No receipt, or any surface unresolved/unseen ⇒ Stage 5.5 is `FAIL`, not `PASS`.

Pass/fail:

- **Web UI `PASS`:** ran on LOCAL dev/preview, not prod; authenticated local dev through Playwright with E2E creds; dogfooded the real customer path through real UI/auth/data, not a bypass or demo harness; desktop and mobile screenshots are non-blank; no overflow, clipping, incoherent overlap, or broken responsive layout; no critical console errors; critical Playwright eval/benchmark flows pass; persona `jury` returns `GREEN`; screenshots are committed to `docs/verify/<ticket>/` and pushed so they render in the PR's "Files changed" tab for the reviewer (NOT raw/release/user-attachments URLs that 404 on a private repo); AND the **visual-review receipt** is present — every surface resolves (non-zero viewable image that decodes / HTTP 200) and a named vision reviewer saw the pixels (a green on "attachment detected" is a FAIL, not a PASS).
- **Plugin/CLI `PASS`:** commands exit cleanly with no stack traces or errors; stdout/stderr is well-formed at both widths with no broken tables, clipped/overflowing output, or garbled layout; help/usage text is present and correct; optional terminal-screenshot vision review returns `GREEN` if used.
- **Backend-only `not_applicable`:** unchanged: include evidence with files touched plus why no browser-visible behavior or UI acceptance criteria were affected.
- **`FAIL` (either mode):** any required check fails. Loop to Stage 4/5, fix, rerun automated tests, then rerun Stage 5.5.

---

## Stage 5.6 — Real `/simplify`

Run this after Stage 5.5 is `PASS` or `not_applicable`, before Stage 6 review.

`/simplify` is a **built-in slash command compiled into the Claude Code binary** — not a skill, not a plugin, not a file. Verified 2026-12-10 against `claude-code/2.1.274`, which carries its own two preamble strings:

```
`/simplify → 4 cleanup agents in parallel → apply the fixes`
`/simplify → <agent tool> unavailable → single-pass inline cleanup → apply the fixes`
```

**So it cannot be declared as a dependency, and does not need to be.** The plugin manifest schema has no dependency field at all (checked across every plugin in `claude-plugins-official`: the fields are name/description/version/author/homepage/keywords/commands/… and nothing resembling `dependencies`). Anthropic's marketplace `code-simplifier` plugin is a different, unrelated thing — a single **agent** file — and is not what this stage means.

This also means searching for it the obvious ways finds NOTHING, which has already wasted one investigation: it is absent from `~/.claude/commands/`, from every `~/.claude/plugins/cache/` tree, and from a session's available-skills list, because a compiled-in slash command lives in none of those places. Do not conclude from those three empty searches that the capability is missing. **Do not build a new simplify skill** either — its lane is exactly ours (review changed code for reuse, simplification, efficiency, altitude cleanups; apply fixes; quality-only).

**Three instruments, in preference order, and the receipt MUST name which one ran:**

1. **`/simplify` itself**, when the pipeline context can reach it. Prefer this.
2. **A parallel cleanup fan-out**, when it cannot: fan out cleanup agents over the changed files via the Agent tool and apply the behavior-preserving fixes. Codex-routed single-pass cleanup is the third choice.

   ⚠ **Do not claim these are equivalent to `/simplify`.** A jury flag on this stage, and it was right: two preamble strings tell us `/simplify` fans out four cleanup agents when an agent tool is present and goes single-pass inline when it is not. They do NOT tell us its prompts, its selection of what to touch, or its accept/reject criteria. Paths 2 and 3 are the same SHAPE at a lower, unverified fidelity. That is why the receipt names the instrument instead of recording "simplify: done".

⛔ **No silent substitution.** A stage that quietly swaps its primary instrument for a fallback and still reports "Stage 5.6 done" is the defect class this pipeline exists to remove: the receipt reads identical either way, so nobody can tell which quality pass the code actually got, and over many features nobody chose the weaker one — it just happened.

**The receipt is written AT Stage 5.6, not in the Stage-10 summary.** Another jury catch: Stage 10 runs after Stages 6, 7 and 8, so a Stage-10 field cannot gate Stage 5.6 — the work would already have been reviewed, merged and deployed by the time the missing receipt was noticed. 5.6 emits `simplify_instrument: /simplify | agent-fanout | codex-single-pass` contemporaneously, and an absent value blocks progression to Stage 5.7. Stage 10 then quotes it rather than being where it first appears.

**Scope: CHANGED CODE ONLY.** Anand asked whether it should run over the whole codebase. It should not, for three reasons, the first of which is disqualifying:

1. **Review becomes impossible.** This stage is behavior-preserving *by assertion* — "discard the patch on any behavior change". A repo-wide patch across hundreds of files cannot be reviewed, so "no behavior change" silently degrades from verified to hoped, bounded only by whatever the tests happen to cover.
2. **Blast radius detaches from the ticket.** A regression found later cannot be bisected to a feature if the simplify commit touched everything, and rollback stops being surgical.
3. **It drowns the cross-family judge.** Stage 6 reviews the diff; a large cleanup diff buries the handful of lines that are the actual feature, and review quality collapses exactly where it matters most.

The tempting counter-argument is that real defects hide in UNCHANGED files — XOS-456 found a stale CI `paths:` filter and an installer shipping 8 of 13 skills, both in files nobody touched. But `/simplify` would not have caught either: those are reference-integrity failures, not complexity. **Gates catch those, not a cleanup pass.** A whole-repo simplify would pay all three costs above and still miss them.

### The whole-repo pass is a real pass — it just gets its own PR

Anand: *"i like full pass simplify as another pass."* Agreed, and the distinction matters: the problem was never whole-repo simplify, it was whole-repo simplify **riding a feature PR**. Separated, objections 2 and 3 go away outright — the diff is the deliverable rather than noise around one, the reviewer knows cleanup is the whole subject, and a later bisect lands on a commit that says so.

⚠ **Objection 1 is reduced, not dissolved, and a jury flag was right to call the stronger claim.** A full suite passing before and after does not *prove* behavior preservation; it proves no covered behavior changed. Uncovered behavior is exactly where a cleanup pass is most likely to break something quietly, and a large diff is still a large diff to review. So the honest claim is narrower: separation buys a reviewer who knows what they are looking at, a measurable before/after on the covered surface, and a bisectable commit — it does not buy certainty, which is why the size rule below is a hard rule and not advice.

**Full-repo simplify pass — a standalone run, NOT a stage of this pipeline:**

⚠ **There is no documented scope flag, and no verified whole-repo invocation.** I drafted this as `/simplify --full` and then checked: the binary carries no `--full`, no `--all` and no scope argument for it (the only `--simplify-*` string in there is git's unrelated `--simplify-merges`). Do not write a flag into a runbook without grepping for it first — inventing plausible CLI surface is the same failure as pinning a plausible model name.

A jury pass then made the sharper point: this section promises broader scope while admitting scope cannot be controlled, and **no whole-repo invocation has actually been run and observed**. So the honest status is that the PASS is specified and the INVOCATION is not. Until someone runs it once and records what it did, treat this as:

- **run it the way the tool allows** — point it at the repo or subtree the ticket names, in a session dedicated to that ticket, and record the invocation used in the PR body;
- the first such PR is also the experiment that establishes whether the tool honours a whole-repo scope at all. **If it only touches changed files, say so in that PR and this section gets rewritten** rather than quietly continuing to promise something nobody has seen.

| | |
| -- | -- |
| **Trigger** | its own ticket, run deliberately. Never auto-fired, never inside a feature run. |
| **Scope** | the whole repo, or a named subtree when the repo is large enough that one PR cannot be reviewed. |
| **Branch** | `chore/simplify-<subtree>-<date>`, one PR, nothing else in it. |
| **Gate** | full test suite + typecheck + build green BEFORE and AFTER, compared. This bounds the risk to UNCOVERED behavior instead of all behavior — a real improvement over the per-feature stage, and not the same thing as proof. |
| **Review** | cross-family jury on the diff, with the rubric told this is a no-behavior-change refactor so it hunts semantic drift rather than design. |
| **Size rule** | if the diff cannot be reviewed in one sitting, SPLIT by subtree and ship several. An unreviewable cleanup PR is the failure mode this separation exists to avoid, and it returns the moment the pass gets greedy. |
| **Forbidden** | shipping it together with a feature, or in the same PR as a behavior change of any kind. |

**Cadence: after a burst of feature work on a subtree, not on a calendar.** Simplify pressure accumulates where code was just churned, so run it where the churn was. A monthly cron would mostly produce empty diffs on quiet subtrees while the hot one keeps drifting.

**One honest limit, so nobody expects the wrong thing.** A full pass cleans complexity. It does NOT find dead references, stale CI filters, or an installer that ships a subset — XOS-456's actual defects, all in files nobody had touched. Those need gates (G1-G11, XOS-457), and a green full-pass must never be read as evidence about them.

Allowed changes:

- dedupe obvious repeated logic
- remove dead code, stale comments, and unused dependencies introduced or exposed by the change
- simplify over-abstraction
- improve names when the diff becomes clearer
- keep public behavior, APIs, schemas, UI, and acceptance semantics unchanged

Forbidden changes:

- broad refactors unrelated to the ticket
- feature or UX changes
- API/schema/migration behavior changes
- acceptance-criteria changes

Discard the simplify patch on any behavior change, acceptance drift, or test failure.

---

## Stage 5.7 — Targeted verification rerun

After Stage 5.6, rerun the impacted verification set before Stage 6:

- tests/evals affected by the changed files
- lint, typecheck, and build when present and relevant
- any Stage 3/5 checks that cover code touched by simplify
- Stage 5.5 again if simplify touched UI, styles, routes, visual assets, browser-visible behavior, or CLI rendering
- **Both halves of Stage 3.5 again when the shipped artifact is a plugin or skill — under the SAME `applicability_3_5a` / `applicability_3_5b` values 3.5a recorded.** Read the receipt table in Stage 3.5; do not re-derive the conditions here. 3.5a flips `new_result` RED → GREEN against the built candidate at the same `base_rev`; 3.5b re-runs because the beats-baseline advantage was measured against the SPECCED skill and implementation or the Stage-5.6 simplify pass can erode it with nothing failing. An advantage measured on a draft is not evidence about what ships. A half marked `na_no_prompt_surface` or `waived_<who>` in `applicability_3_5a` / `applicability_3_5b` stays that way here and is not silently promoted back to required. **`pre_build: skipped_no_target` defines ALL of 3.5a's result fields, not two of them.** A judge caught that exempting `cases_total` and `suite_digest` while still demanding `new_result: RED`, `red_cause: assertion_failure` and a matching `cases_new` left the path self-contradictory. When 3.5a could not run, its entire result set is `na`: `cases_total: na`, `cases_new: na`, `new_result: na`, `existing_result: na`, `red_cause: na`, `suite_digest: na`. Stage 5.7 then establishes all of them for the first time and compares against nothing. 5.7 is still required; it simply has no earlier run to equal.

If the rerun fails because of the simplify patch, discard the simplify patch and rerun Stage 5. If the failure persists without the simplify patch, return to Stage 4/5 and fix the underlying issue.

---

## Stage 5.8 — Plugin / skill sandbox-install + turn-on verification — CONDITIONAL

Run after Stage 5.7 is green and before Stage 6. **Fires by SHIPPED-ARTIFACT-CLASS, not path-glob:** any change whose shipped artifact is a plugin, skill, or engine, OR that touches a shared `install.sh`, `.claude-plugin/marketplace.json`, `.claude-plugin/plugin.json`, or a vendor path. Plain app/code/config work → skip to Stage 6.

**Why:** "merged" ≠ "activated." A plugin can pass tests, merge, and even install, yet fail to actually TURN ON — the skill doesn't activate, the engine entrypoint throws, a hook doesn't fire, or the version-consistency gate rejects it at install. That failure is invisible until a user installs it — the exact defect that killed codi (source at 4.30.0, vendored/installed at 4.27.0, statusline stale; nobody caught it until a human saw codi dead). This stage moves that discovery left of the user.

**Step 1 — sandbox install (ISOLATED, never the live env).** Install the just-built plugin into a throwaway sandbox: a temp `HOME` and temp `CLAUDE_PLUGIN_DATA` exported for the subprocess only. NEVER install into the live `~/.claude` from the pipeline. Confirm the install completes with zero errors (version-consistency, manifest parse, file layout).

**Step 2 — turn-on verify INSIDE the sandbox.** Prove the artifact ACTIVATES, not merely name-resolves:
- **skill:** it must ACTIVATE on its trigger (produce its behavior / load its body), not just appear in a registry listing.
- **engine / plugin:** run a real entrypoint (a command or skill it provides) and confirm non-error output.
- **hooks:** the hooks it registers must fire (e.g., a UserPromptSubmit / Stop hook emits its expected marker).

**Step 3 — FAIL-HARD.** If the sandbox install fails OR the artifact does not turn on, BLOCK: return to Stage 4, fix, rerun Stage 5 → 5.5/5.6/5.7 as applicable, then rerun 5.8. Do NOT advance to Stage 6 on a plugin that installed but did not activate. Sandbox unavailable ⇒ BLOCK (no silent skip) — same contract as the other fail-hard gates.

**Output:** a one-line turn-on receipt (artifact-class · sandbox path · activated=yes) carried into the Stage 6 review and the PR body.

---

## Stage 6 — Cross-family review

This stage is NON-OPTIONAL. The pipeline runs the cross-family judge between green build and PR — there is no decision to skip, and (running on cheap fish: agy + codex, off the Opus wall) no cost reason to. A PR produced without this stage is a pipeline violation the merge gate (Stage 8) will refuse.

Run cross-family review after Stage 5.8 is green and before PR.

Use `agy`/Gemini for:

- large diffs
- large files
- browser-visible behavior
- smoke-review candidates

Do not pass secrets to Gemini/agy.

**Use the `jury` skill (cross/jury — the canonical cross-family reviewer)** for the verdict — it runs ≥2 cheap cross-family fish (Gemini-Flash + GPT-nano) first and escalates to ONE expensive tiebreaker only on disagreement. Do NOT make the Opus whale the default judge. The whale steps in only if `jury` escalates AND the tiebreaker still can't resolve. Whale always does the final hallucination-catch (cheap: scan, don't re-execute).

**Apply domain-persona lenses, not only cross-family.** Cross-*family* (Gemini + GPT) catches training-distribution blind spots; cross-*persona* catches domain blind spots. For UX / visual artifacts, run the judge with `--persona "Steve Jobs" --persona "Jony Ive"` (as Stage 5.5 already does); for architecture use a systems-caliber lens, for data a statistical lens. Route the persona set by the artifact's domain.

**FAIL-HARD if no fish are reachable:** if `jury` cannot reach ≥1 cross-family fish, HALT the pipeline and surface this fish-remediation block. NEVER silently skip and proceed to PR. This mirrors the FAIL-HARD invariant and co-dialectic Protocol 8 T3 behavior.

```text
FISH REMEDIATION REQUIRED
WHAT: Stage 6 cannot reach any cross-family judge fish, so the /ship-feature pipeline is halted before PR.
HOW: restore at least one cross-family judge route (agy/Gemini or Codex/OpenAI), fix auth/network/tool installation, rerun jury, and only continue once ≥1 fish returns a result.
```

Required verdict: `GREEN` or `RED`.

**Adversarial judge-flag verification — no flag is acted on blind (XOS-218 amendment B).** The judge is a *detector*, not an authority. Across a 2026-07 run, roughly HALF of all judge flags were hallucinations from truncated diffs (claiming reorders/files/Suspense boundaries didn't exist when they did) — blind compliance would have ADDED defects. So every flag is verified against the actual code with **line evidence** and classified before any fix:
- **CONFIRMED** — reproduced against the real code → fix with the smallest correct change, test included.
- **DISPROVEN** — the code contradicts the flag → document in the PR with the disproving line refs (the receipt IS the review artifact); do NOT "fix" it.
- **PRE-EXISTING** — real but not introduced by this change → follow-up ticket with a root-cause note, never scope creep.
A fix without a line-evidence receipt AND a skip without a line-evidence receipt both FAIL this stage. This is the FEEDBACK-LOOP invariant applied recursively to the feedback itself.

If `RED`, Codex fixes the CONFIRMED flags (only) and returns to Stage 5, then repeats Stage 5.5/5.6/5.7 and Stage 5.8 as applicable before review runs again.

At the END of Stage 6, emit the canonical receipt block below, populated from the `jury` JSON: `final_verdict` → `verdict` (`GREEN`/`RED`), families that returned → `families`, `all_flags` count plus one-line summary → `flags`, `cascade.escalated` → `escalated`, and the current ISO8601 timestamp → `ts`.

**Cross-family health line (XOS-210 — read the AUTHORITATIVE structured field, not `all_flags[0]`).** The judge JSON now carries a top-level `cross_family` object (co-dialectic ≥ 4.35.0): `{ distinct_families_returned, degraded, down_lanes:[{family,model,reason}] }`. Populate the receipt's `cross_family` line from it — NEVER infer cross-family health from the `families` list alone (a lane that errored/timed-out/emptied is silently absent from `families`, which is exactly the blind spot this line exists to surface):

- If `cross_family.degraded` is `false` → `cross_family: intact (N distinct families)`.
- If `cross_family.degraded` is `true` → `cross_family: ⚠ DEGRADED — <down family> lane down (<reason>); this T3 review was NOT truly cross-family`. **A degraded cross-family result on a T3+/publishing/irreversible change is a `human-merge` trigger** — the reviewer only had one family's blind spots. Auto-apply `human-merge` (Stage 8) when `cross_family.degraded` is true AND stakes are T3+.
- If the judge JSON has no `cross_family` field (older co-dialectic) → `cross_family: unknown (judge < 4.35.0 — upgrade to surface degradation)`.

```markdown
<!-- ship-feature-judge-receipt:v1 -->
## 🧪 Cross-family judge receipt
- verdict: GREEN | RED
- families: <comma list of families that actually returned, e.g. google, openai>
- cross_family: intact (N distinct) | ⚠ DEGRADED — <family> lane down (<reason>) | unknown (judge <4.35.0)
- flags: <count> — <one-line summary or "none">
- escalated: yes | no
- ts: <ISO8601>
```

---

## Stage 6.7 — Local reliability pre-sweep — before `gh pr create` (XOS-218 amendment E)

Run LOCALLY on the touched files immediately before Stage 7, because SonarCloud (and similar CI linters) surface reliability findings PIECEMEAL as PR annotations — observed 2026-07 to take THREE round-trips on one PR (non-null assertions → array-index keys → a11y BUG-class rules), each round-trip a full ~8–12 min CI cycle plus a whale diagnosis turn. A 5-second local sweep eliminates the loop. This is the local-first gate rule (above) applied to Sonar: catch it here, not in CI.

Run the reliability-rated patterns Sonar gates on against the touched files (a codified `bun` handler is the target; greps are the interim):

```
grep -rnE '\w+!\.|\)!\.'      <touched files>   # non-null assertions
grep -rnE 'key=\{i(ndex)?\}'  <touched files>   # array-index React keys
grep -rn  '<label[^>]*>'      <touched files>   # labels missing htmlFor / control association
grep -rn  'onClick'           <touched files>   # click handlers on non-interactive elements (a11y)
```

Fix **root-cause** — stable-id registries, native `<label>` semantics, narrowed types. **Suppressions are FORBIDDEN** (consistent with FAIL-HARD): a `// NOSONAR` / eslint-disable to pass the sweep is a violation, not a fix. Only open the PR once the touched files are clean. **Litmus:** "Did the pre-sweep run on the touched files before `gh pr create`?"

---

## Stage 7 — PR

Codex creates an unmerged PR:

```bash
gh pr create --fill
```

PR must include:

- spec link: `docs/plans/<slug>.md`
- tests/evals run
- Stage 5.5 visual/CLI verification status
- Stage 5.6 simplify summary and Stage 5.7 rerun status
- the cross-family judge RECEIPT block (the `ship-feature-judge-receipt:v1` marker + verdict/families/flags/escalated/ts) — verbatim from Stage 6. The merge gate (Stage 8) BLOCKS any PR whose body lacks this receipt.
- known risks / rollback

Do not merge.

---

## Stage 8 — Merge + deploy

Before merge or push, re-check the Linear claim:

```bash
bun run ${CLAUDE_PLUGIN_ROOT}/rules/sdlc-work-claim/handler.ts '{"action":"check","ticket":"<ticket>","session":"<session>"}'
```

Abort unless the command exits 0 and the JSON still shows `owner_session` equal to this run's `session`, `reclaimable:false`, and a fresh heartbeat. A session that lost or released the claim must not merge, push, or deploy.

**Merge gating (LOCKED 2026-06-09 — Gate B; NO GitHub branch protection):**
ONE concept, ONE phrase to remember: **"human merge needed"** (matches the `human-merge` Linear label). Default is autonomous; this phrase is the only brake. No invented keywords (no "coffee"/"non-auto"), no files, no session-ids.

**Cross-family receipt backstop (XOS-138):** `ship-feature-gate` now FAIL-HARD blocks `gh pr merge` when the target PR body lacks the `ship-feature-judge-receipt:v1` receipt from Stage 6. This is the structural backstop for the human-visible receipt in the PR body.

```text
DEFAULT = auto-merge on CI green  (gh pr merge --auto --squash)
STOP at PR for a human to merge IF either:
  • the user says "human merge needed" in the session   → that session stops at PR
  • the ticket has the `human-merge` label (or says "human merge needed" in its text) → that ticket stops at PR
```

- **Two scopes, same words.** Say it in a session → the whole session stops at PR. Put it on a Linear ticket → that ticket stops at PR. Nothing said = auto. The conversation/ticket IS the state — nothing shared across sessions, so no collision by construction.
- **Session state:** `ship_mode != "auto"` is the session-scope brake created by the exact phrase **"human merge needed"**.
- **Auto-escalation (defense in depth):** the build agent AUTO-APPLIES `human-merge` when the diff hits a risk heuristic even if the human didn't say it — publishing/irreversible surface (Substack/LinkedIn publish), auth/secrets, schema migration, large blast radius, jury RED, OR **`cross_family.degraded: true` on a T3+ change** (XOS-210 — the Stage-6 review lost a family, so it carried only one family's blind spots; a degraded cross-family review is not a sufficient cross-family gate for T3+/irreversible work). Maps to stakes tiers (T0–T2 auto, T3+ human).
- **Adapt AI:** human-merge always — not via this local flow at all; AdaptAI builds route through Tier-2 cloud; the ship command's personal-repo allowlist NEVER touches `~/aifund-adaptai`.

If Gate B stops, present the PR URL, review verdict, test summary, deploy plan, and the `human-merge` reason. Do not merge or deploy.

If Gate B does not stop, **hand merge + deploy to a Haiku sub-agent** (`claude --model haiku -p` or Agent `model: haiku`) — the Opus whale must not watch the build/poll loop (XOS-218 amendment D: the whale touches only spec-pinning, stage-gate judgment, judge-flag adjudication, and merge/release decisions; watchers/plumbing route down).

**Never open-and-wander (the anti-collision rule).** The pipeline does NOT open a PR and move on — a PR left untended is where "sits waiting → forgets to rebase → collision mess" is born (a SELF-MONITORING / no-silent-stall violation). The Haiku/Monitor watcher owns the PR THROUGH to a terminal state: it watches checks to green, rebases on `main` drift, merges, and reports — or, if the watcher stalls or the PR blocks, it escalates loudly. A run is not "done" with a PR still open unless Gate B explicitly parked it for human merge. Because CI is a thin backstop and the real gates already ran locally (see the local-first gate rule), the watcher's wait is short — it is not babysitting a 10-minute Actions matrix that re-runs local work.

1. The Haiku sub-agent queues the autonomous merge:

```bash
gh pr merge --auto --squash
```

2. After the PR is merged, if the repo has a relevant `ship-*` command, the Haiku sub-agent runs that.
3. Else the Haiku sub-agent runs the default deploy path:

```bash
git pull --ff-only origin main
railway up -y
# poll deploy until SUCCESS
# curl production URL and verify expected response
```

Haiku reports back the deploy id + SUCCESS/curl status. Record the deploy id.

---

## Stage 9 — PUBLISH + BROADCAST + ENSURE

Run only after Stage 8 merge/deploy is confirmed. For human-merge PRs, this fires on merge-detection once the PR reaches main. "Shipped" means activated across the running swarm/users, not merely merged.

Detect the artifact class from the merged diff and run every matching recipe. Each recipe must include a LOUD skew check before PASS; stale activation is `RED`, not "done".

- **plugin / skill / engine** (`plugins/**`, `skills/**`, `engines/**`, `.claude-plugin/**`) — PUBLISH: vendor the merged `origin/main` source into the marketplace (`git archive` merged main → `agent-marketplace/engines/<plugin>/`), bump `agent-marketplace/.claude-plugin/marketplace.json`, and push. BROADCAST: post the bus bulletin (Linear comment / AGENTS) with `<plugin>@<new-version>`, reinstall path, and what changed. ENSURE: carry `requires_reload: <plugin>@<new-version>` so sessions run `claude plugin install <plugin> && /reload-plugins`; run `bun run ${CLAUDE_PLUGIN_ROOT}/rules/ship-feature-publish-gate/handler.ts` for `<plugin>` or `all` and treat any `⚠ STALE` line as the loud reload block until remediated.
- **cyborg substrate** (`constitution/**`, `.githooks/**`, `rules/**`) — PUBLISH: push `origin/main`. BROADCAST: file a bus delegation to the CYBORG AGENT with the merged SHA and changed substrate paths. ENSURE: the CYBORG AGENT runs the shared `~/cyborg` primary-sync (`stash` + `pull`) and reports the shared primary HEAD. The xos pipeline ROUTES this lane only; it never syncs the shared primary itself. Skew check: delegation stays loud until shared primary HEAD equals `origin/main`.
- **workspace settings/config** (MCP, `workspace.manifest.yaml`) — PUBLISH: edit the manifest as the root of truth. BROADCAST: publish the manifest version/hash and impacted agents/tools. ENSURE: run `sync.sh` to compile and propagate to every agent + tool. Skew check: generated target hashes/versions must match the manifest or list each stale target loudly.
- **SaaS / web product** — PUBLISH: the Stage-8 deploy. BROADCAST: deploy id, expected build/client-bundle version, flags, and migrations. ENSURE: cache/CDN bust, client bundle version-bump, client reload path (service-worker update / "new version" prompt), feature-flag flip, and migration applied. VERIFY a live user receives the new version, not a cached old bundle. Skew check: live build id/bundle version/flag/migration state must match expected or list the stale surface loudly.
- **backend-only / non-distributable** — `not_applicable` with evidence: changed files, service boundary, and why no plugin cache, shared substrate, workspace manifest, client bundle, flag, migration, or distributable artifact needs activation.

Stage 9 result must be `GREEN`, `RED`, or `not_applicable` with evidence. Declare done only after Stage 9 is `GREEN` or `not_applicable`.

---

## Stage 10 — Completion protocol

After Stage 9 PUBLISH+BROADCAST+ENSURE is `GREEN` or `not_applicable`, close the loop. Three artifacts — none optional:

1. **Update the PR body** summary: what was fixed, tests/evals run, judge verdict, deploy/smoke status, Stage 9 publish/broadcast/ensure status, any `requires_reload`, known risks, rollback path.
2. **Post a COMMENT to the Linear ticket AND set it Done.** The `complete` action does BOTH — it does not just flip the status, it writes a structured completion comment so other sessions/humans see WHO did WHAT. The comment carries: *what was fixed · which session + host did it · findings discovered · the PR URL*:

```bash
bun run ${CLAUDE_PLUGIN_ROOT}/rules/sdlc-work-claim/handler.ts '{"action":"complete","ticket":"<ticket>","session":"<session>","host":"<host>","summary":"<what fixed>","pr_url":"<pr-url>","findings":"<tests, judge verdict, deploy/smoke, Stage 9 activation/ensure, rollback notes>"}'
```

3. **Confirm** the ticket comment is posted and the state is `Done`.

The ticket comment is the cross-session coordination wire — skip it and the next agent/human can't see who shipped what (GROW-AND-GROW-OTHERS). Do not declare the run complete until Stage 9 evidence is recorded, the `complete` action returns `PASS`, the completion comment is on the ticket, and the ticket is confirmed Done.

---

## Final report

```text
━━━ /ship-feature complete ━━━

Feature:      <slug>
Ticket:       <ticket>
Spec:         docs/plans/<slug>.md
Branch:       feat/<slug>
PR:           <url>
Review:       GREEN / RED
Deploy:       <deploy-id-or-none>
Activation:   GREEN / RED / not_applicable
Reload:       <requires_reload-or-none>
Board:        Backlog→Design→Build→Review→Deploy→Done
```

Loop closes at Stage 9 activation/ensure, not at PR.
