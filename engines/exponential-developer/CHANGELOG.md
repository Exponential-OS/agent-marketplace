## [2.11.0] - 2026-12-14 - Stage 8 merges only once CI has concluded green

Stage 8 prescribed `gh pr merge --auto --squash` as "auto-merge on CI green". `--auto` only
waits for checks that branch protection *requires*, and this pipeline runs with no branch
protection — so `--auto` had nothing to wait for and merged at once. The flag was being
treated as if it were the wait. (XOS-534.)

| PR | what happened |
| -- | -- |
| brand-amplification-engine #23 | `test: pending` → `--auto` → `state: MERGED` → `test: FAILURE`, main red until a fix-forward |
| xos #63 | the rollup listed only `test: SUCCESS` when read; SonarCloud reported FAILURE **19s later**; the PR merged **6s after that** |

The second row is mine, from earlier the same day, and it is the more useful one: I was not
using `--auto`. I was hand-rolling "wait until the rollup is green" on every merge, and it was
just as broken, only slower. A rollup can be all-green while still missing a check that has
not surfaced yet.

### `skills/ship-feature/merge/run.ts`

Stage 8 now runs a primitive that waits, then merges, then re-reads the PR to confirm. It
refuses to merge unless:

- the rollup is **non-empty** — empty means nothing ran, not nothing failed;
- every check has **concluded** — pending means wait, then fail loudly at the timeout;
- every check is **green and at least one actually ran** — all-skipped proves nothing;
- green **held for a settle window with no new checks surfacing** — checks arrive in waves,
  workflow jobs first and third-party apps later, and a new one restarts the clock;
- the **head commit never moved**, and the merge itself passes `--match-head-commit`, so it can
  only merge the exact commit it watched go green.

Nothing is advisory by default. `--advisory "<check>"` lets a named check report without
blocking, so any exception is explicit at the call site. The SonarCloud failure on #63 was
real — 3.7% duplication on new code, the liveness function copied into a third gate, which is
XOS-533 — so the default does not carve it out.

### What is deliberately not done here

The primitive enforces this on the documented path. It does **not** stop an agent from typing
`gh pr merge --auto` by hand; that belongs in `ship-feature-gate`'s merge interception, which is
unwired and has an open PR (#62) in the same handler. Marked `[NOT CODIFIED]` in SKILL.md with an
owner and date, rather than implied.

### Verification

Led by the two real incidents replayed. Two mutants survived the first pass, and each showed a
test passing for the wrong reason: a blanket-advisory bug slipped through because its
"required failure still blocks" case had no passing check, so the all-skipped rule produced the
FAIL instead; and the check-set tracking was untested because a late check that *fails* ends
the run before set changes matter — the case that needs it is checks surfacing in waves.

### What the cross-family review changed

The OpenAI lane could not run: the workspace was **out of credits**, and both Codex attempts
returned that error rather than a review. (I first read the empty output as a formatting
mismatch in my own filter — it was not; there was no review to filter.) The review came from
**Gemini** instead, and it found defects in the primitive itself, all fixed here:

- **It could hang forever.** There was no overall timeout while green, so checks that kept
  surfacing reset the settle clock indefinitely; a non-numeric timing flag became `NaN`, which
  disabled the timeout outright. Now there is one budget regardless of verdict, and every timing
  value is validated.
- **An empty head SHA dropped the pin.** A missing `headRefOid` became `""`, and
  `--match-head-commit ""` makes `gh` omit the guard. Now a non-SHA head is refused twice — in
  the decision and in the command builder.
- **A `gh` warning corrupted the read.** stdout and stderr were concatenated before
  `JSON.parse`; now they are kept apart, and `spawnSync`'s error is no longer discarded.
- **The merge outcome was read once.** GitHub's read side lags, so a real merge could be
  reported as a failure, and a merge command that timed out after GitHub accepted it was never
  re-read. Now the outcome is re-read with retries in both directions.
- **A conflicted PR was blamed on missing CI.** GitHub skips `pull_request` workflows on a
  conflict, leaving an empty rollup; conflicts are now checked first.
- **Re-runs blocked forever.** Duplicate check names are now judged by their latest attempt —
  and without timestamps, by the *worse* outcome, so an ambiguous duplicate can only block.
- **Advisory was abusable.** A passing advisory check could stand in for required checks that
  never ran; a waiver was not disclosed; a typo silently matched nothing; and
  `--advisory --settle-ms 1000` swallowed a flag as a check name. All four fixed, and every
  waiver now appears in the success message.
- Also: a `CHANGES_REQUESTED` review now blocks, and one transient read error is retried rather
  than failing the merge.

A **second Gemini pass** over the fixed code confirmed no double merge, and found five more:

- **A merge by someone else read as ours.** If our pinned merge was refused because another
  head was merged meanwhile, the re-read saw `MERGED` and reported success. Success now requires
  the PR to be merged *at the commit whose checks were watched*; anything else is a failure that
  says which commit actually landed.
- **De-duplication could hide a failure.** It compared one entry's start time with another's
  finish time, broke ties toward whichever came later in the array, and merged same-named jobs
  from different workflows. Now only like fields are compared (`startedAt`, then `createdAt`,
  which is all a status context carries, then `completedAt`); a tie or no common field keeps
  the worse outcome; and the workflow is part of the key.
- **`CHANGES_REQUESTED` was still invisible here.** `reviewDecision` is null without branch
  protection — the normal case for this pipeline — so the earlier fix never fired. Each
  reviewer's latest review is now read too.
- **An empty rollup was judged before mergeability was known.** It now waits for GitHub to
  compute mergeability, so a conflict is reported as a conflict.
- **Advisory typos only surfaced after a merge.** They now appear on every refusal too, where
  they are most likely the explanation; an empty `--advisory` name is rejected.

**Not fixed, and inherent to poll-then-merge without branch protection** — tracked separately:
a required check that never reports at all (there is no declared list of required checks to
compare against), rollup truncation past GitHub's page size, a base branch that advances after
CI passed, and the residual window between the last poll and the merge for anything other than
the head commit.

### The primitive refused its own PR

Run against this PR to merge it, the primitive waited through the settle window and then
**refused**: SonarCloud's quality gate had failed after `test` passed. That is the PR #63 case,
caught this time. The findings were real and are fixed here: an `Array.prototype.sort()`
without a compare function (Sonar classes this as a bug — the D reliability rating), `gh`
looked up on `PATH` for every call (now resolved once to an absolute path), cognitive
complexity of 30 and 19 in the two core functions (split into single-purpose helpers, no
behaviour change), a nested template literal, and a bare `child_process` import.

Re-running the mutants after that refactor found one more gap: green that drops to pending and
comes back with the same check names (a re-run) was not proven to restart the settle clock. It
is now.

44 tests. **38 distinct mutants, every one killed** — the original twelve re-verified after the
rewrite, one per first-round fix, and thirteen for the second round. One second-round mutant
survived at first (no test had entries with *different* timestamp fields); a test was added and
it now dies. The parser was re-run against real `gh` output for a merged and an open PR,
read-only, including that a merged PR keeps its final head as `headRefOid`, which the
merged-at-our-commit check relies on. Wired into CI's run and count steps, since a suite CI
does not collect reads as green.

588 passing across all counted suites; CI's floor raised 544 → 588.

---

## [2.10.0] - 2026-12-14 - design-review-gate: three defects, one root cause

Stage 4 is gated by `design-review-gate`: a build may not start until the spec's design
review sidecar is GREEN. To check the sidecar it must first find the spec, and when the
build command does not name one it falls back to the `/ship-feature` active-marker
directory. That fallback had three independent defects, all from one cause — it read a
shared, machine-wide directory as if every marker in it belonged to the caller.

| axis | before | after |
| -- | -- | -- |
| **identity** | first fresh marker whose slug named an existing plan, from **any** session and **any** repo | only markers for **this** repository |
| **liveness** | `started` only, so a run lost its spec 4h after being claimed | heartbeat, then `started`, then mtime |
| **remedy** | "re-run design-review/run.ts, rerun once the sidecar is GREEN" | names the four ways to identify a spec |

### Why the fallback is scoped rather than deleted

The obvious simplification was to drop the marker fallback and resolve the spec from the
cwd's branch. It would break the common case. Stage 4's default is one linked worktree per
workstream, branched `feat/<slug>-<workstream>`, so a branch slug is `<slug>-<workstream>`
and never matches `docs/plans/<slug>.md`. On the default build path the marker is the
**only** source that resolves the spec. The defect was never that the fallback exists; it
was that it trusted strangers.

### Identity is the repository, read from git — not a path prefix

A marker now counts only if its `worktree` shares a **git common directory** with the build.
Common dir rather than "is the cwd inside the marker's worktree" because the workstream
worktree lives under `/tmp` and is *not* inside the marker's directory — but it is the same
repository. A mutant that swaps `--git-common-dir` for `--show-toplevel` fails a real-git
test, which is what proves the distinction is necessary and not merely sufficient: toplevel
would call a linked worktree a different repo and false-BLOCK the default build.

A marker with no usable `worktree` cannot prove which repository it belongs to, so it is
excluded rather than trusted.

### Liveness: the third consumer #59 missed

#59 (XOS-364) fixed `started`-as-liveness in `ship-feature-gate` and `cost-routing-gate`. This
gate reads the same directory and was left on `started`, so a run longer than four hours
still lost its spec mid-build. Ported with identical semantics on purpose — three gates
reading one directory must agree on what "alive" means. Three copies of one function is
itself the defect that let one drift; extracting a shared primitive is tracked separately.

### The HOW that looped

An unresolved spec reused the message for a bad sidecar: *re-run the review, rerun the build
once the sidecar is GREEN*. But a spec that cannot be **found** may already have a GREEN
sidecar. An agent obeying it re-ran a multi-minute review, got GREEN, retried, and blocked
identically. FAIL-HARD's premise is that the HOW works; this one was specific, actionable and
wrong. It is now its own message, which says plainly that this is a resolution failure and
lists the four ways to resolve it.

### Verification

Four tests red against the unfixed handler first — the original 8 all pass `spec_path`
explicitly, so they short-circuit at the first resolution source and had never once reached
the marker path. Four mutants killed, each by exactly one test, so every axis has its own
guard. Plus a real-git test in the true Stage-4 shape — build in a linked worktree, marker
naming the primary — because every other test mocks the function that decides the outcome.

### What the cross-family review changed — including what it got wrong

Codex (OpenAI) reviewed the first cut and reported eleven findings. Three were defects **this
change introduced**, and they are fixed here:

- **An unverifiable identity counted as one.** When `realpath` failed, the first cut returned
  the raw `rev-parse` text. On git older than 2.31 the path-format flag is unsupported and
  echoed with exit 0, so two unrelated repositories produced the *same* garbage string and
  compared **equal** — a foreign marker matched. `canonicalCommonDir` now accepts only one
  absolute path that resolves on disk, and fails closed otherwise. Its tests include `"."`: a
  relative path that *does* resolve, but against the gate's own cwd rather than the build's,
  so it would name the wrong repository. Without that case a mutant dropping the absolute-path
  check survived, because every other input failed `realpath` on its own.
- **An inherited `GIT_DIR` made every repository identical.** With it exported, git resolves
  any directory argument to that one repository. The lookup now runs with the
  repository-selection variables stripped. Real-git test with `GIT_DIR` set.
- **Scoping the classifier made a lookup failure fail OPEN.** Build *recognition* and spec
  *resolution* are different questions and must fail in opposite directions. The first cut
  scoped both, so for marker-dependent build commands a missing worktree or a git error meant
  "not a build" — which passes unreviewed. Recognition is unscoped again; only resolution is
  scoped, so a foreign marker now reaches the unresolved-spec BLOCK instead.

**One finding did not reproduce.** Codex reported that a marker file containing JSON `null`
would throw past the parse guard. It does not: the freshness check parses the file first,
indexes a heartbeat field on `null`, throws, and its own `catch` skips the marker — before
anything else ever indexes it. Confirmed on the unfixed 2.9.0, which BLOCKs correctly. The
object check this change adds is defense-in-depth, not a fix, and its tests pin behaviour
rather than a line.

**And one claim of mine was wrong.** Before reproducing it I wrote that a single malformed
marker had *silently disabled this gate for every build*, because `processInput` fails open on
an unexpected exception. The fail-open is real; the bypass is not, for the reason above. One
run against 2.9.0 disproved it. Recorded because a confident mechanism nobody executed is the
failure this whole release exists to remove.

The remaining findings are real but pre-existing, or need a decision rather than a patch, and
are tracked rather than folded in: run identity *within* one repository (two sessions on the
same repo can still satisfy each other's fallback), a run whose marker worktree was removed,
relative `spec_path` inside a marker resolving against a subdirectory cwd, and future
timestamps reading as fresh — which affects all three gates, so fixing it in one would recreate
exactly the divergence this release repairs.

18/18 in this gate, 406/406 across all suites, 39ms on the common (non-build) path.

---

## [2.9.0] - 2026-12-12 - receipt template and parser coherence (XOS-484, XOS-474 holes 1–3)

> Rebased onto main 2026-12-13: 2.4.0 shipped while this PR was parked; #59=2.5.0,
> #56=2.6.0, #54=2.7.0, #57=2.8.0, so this entry is 2.9.0.

- The indent allowance was HALF-APPLIED: attempt detection undented but `malformed()`'s
  timestamp scan did not, so an indented receipt was detected yet unorderable, and an OLDER
  indented receipt blocked instead of being reported stale. Both now undent identically.
- Attempt detection looks only at the first two positions after the marker, not any of the
  next eight lines, so an ordinary prose bullet reading `- verdict: ...` several lines below
  a mention no longer counts as a receipt attempt.
- The block message said the gate checks the block is "recent". There is a +5 minute future
  ceiling and NO age floor, so a years-old timestamp passes. Reworded to say exactly that.

- **SKILL.md re-synced to the implementation.** The round-8 prose was written for a first,
  blunter rule ("the marker must be alone on its line") that was then refined in code and
  never re-synced — this ticket's own doc/code divergence, committed inside the fix for it,
  and caught by the cross-family tiebreaker. The doc now states the actual rule: an attempt
  requires a receipt to follow within a window bounded at the next marker, up to three
  leading spaces are tolerated, and a mangled non-standalone marker line followed by a real
  heading IS still an attempt.
- An indented genuine receipt is no longer SILENTLY skipped. Attempt detection tolerates up
  to three leading spaces — Markdown's own allowance and what the fence rule already uses —
  so a receipt pasted under a list item is diagnosed rather than vanishing, which was the
  vanishing-RED failure in a narrower disguise.
- The block message no longer implies that a well-formed receipt proves a judge ran. It now
  says plainly that a well-formed block is self-attested and unbound (XOS-474) and that this
  gate checks only well-formedness, recency and internal consistency.
- FLOOR 503 -> 504; ship-feature-gate 160 -> 161 tests.

- **Mentioning the receipt marker no longer blocks a valid receipt.** `readJudgeReceipt`
  admitted any line containing the marker, so a prose mention — with no `- ts:` in its
  window — became an unorderable malformed block and failed closed, hard-blocking the valid
  receipt below it. The PR body for this change mentions the marker token and would have
  blocked itself. A marker now counts as an attempt only when a receipt attempt follows it
  (the heading, or a `- verdict:` line) within a window bounded at the NEXT marker, so the
  check cannot borrow the following receipt's lines. Deliberately not keyed on the marker
  being alone on its line: a mangled `extra <!-- ... -->` line followed by a real heading is
  still an attempt, because skipping it would let a broken RED vanish behind an older GREEN.
- **The fence-exclusion claim is corrected to best-effort.** A bare ``` inside an HTML
  comment flips fence parity so a later fenced receipt reads as live. Accepted knowingly
  rather than fixed with more Markdown lexing — rounds 2-7 each patched one lexing edge and
  introduced the next regression — because anyone able to construct it could simply paste the
  receipt unfenced and pass just as easily. It grants nothing self-attestation does not
  already grant. Pinned by a test so a future reader does not rediscover it and rebuild the
  lexer. Real protection against a copied receipt needs binding (XOS-474), not region
  detection. The handler message and SKILL.md both say so now instead of claiming receipts
  inside fences do not count.
- FLOOR 496 -> 503; ship-feature-gate 153 -> 160 tests.

- Round 7 supersedes the comment/code-span visibility rules below: delete HTML
  comment stripping (reversing round 2) and inline-code-span masking. Hiding a
  self-attested receipt in a comment is a cosmetic inconsistency, not a bypass:
  its author can equally type it in plain view. Comment detection caused ordinary
  prose false positives. Strict placeholder validation already rejects the literal
  SKILL.md template, even unfenced. Only fenced blocks are excluded now; retain
  line-ending normalization, unterminated-fence handling, and all receipt semantics.
- Invert comment-hidden assertions with rationale; extend round-6 prepend/append
  properties for multiline code, outward-pairing comment backticks, same-line
  comments/code, escaped backticks, and tab indentation.

- Measured workflow FLOOR rises from 486 to 496 (ship-feature-gate: 143 to
  153); no coverage reduction. Adversarial single-run milliseconds, before → after:
  fence 0.757 → 1.195; degraded 0.452 → 0.308; unmatched inline runs
  0.752 → 0.244; nested reason 1.880 → 1.722; unclosed reason 0.778 → 0.729.
  These are noisy timings, not a claim that every input became faster.
- A line-start unmatched fence inside a multiline comment still hides subsequent
  text under the fences-only rule. Accepting that specific case would require
  comment-aware fence handling; the conflicting acceptance request is unresolved.

- Round 6: scope backtick pairing to each line; unmatched runs cannot erase later
  receipts or HTML comment closers across block boundaries. Mask four-space-indented
  code lines before comment detection. Preserve fences → per-line spans → comments
  → receipt matching. Document unterminated-fence visibility.
- Add named prepend/append context invariants, hidden-receipt companions, and the
  three reported reproductions; prove the context invariant fails with global pairing.

- Round 5 (supersedes ordering/visibility descriptions below): share non-future-first
  ordering between selection and malformed staleness; equal-timestamp malformed
  blocks retain the fail-closed guard. A future GREEN cannot hide a real malformed RED.
- Normalize line endings, strip fences, strip backtick spans, strip HTML comments,
  then match receipts. Literal comment tokens in code no longer swallow live receipts.
- Parse balanced DEGRADED reasons in linear time; trailing notes accept parentheses
  and semicolons. Add regression coverage and re-measure adversarial inputs.


- Round 4 (supersedes round-2/3 descriptions below): intact requires at least two
  distinct families; accept both distinct/distinct families wording and trailing
  whitespace. Validate family token syntax in every health branch, allowing dots,
  underscores and slashes; deduplicate case-insensitively for counts.
- Prefer non-future valid receipts over all future valid receipts; preserve newest-ts
  and later-block ties within each group. Report RED/degraded history for every
  winning health/verdict. Authentication remains open under XOS-474.
- Defensively detect fences before the standalone-marker comment exemption. The
  reported fence bypass did not reproduce; its regression still blocks.
- Correct Stage 6 prose: stale malformed blocks are reported, newer/equal or
  unorderable ones block; describe future ordering and actual gate limitations.


- Require the documented `cross_family` line and expose `degraded: true | false | null`.
  Unknown syntax is malformed, never silently healthy. Validate family tokens and
  cross-check the intact count; degraded runs need not match attempted family counts.
- Required rather than optional is deliberate: the four most recent PRs (#50–#53)
  carry zero cross_family lines, so there is no in-flight usage to break; the gate
  remains deliberately unwired (wire-coverage.json, XOS-376). Optional let this signal
  stay dark for five months. This is the cheapest moment to require it; override
  knowingly if these deployment assumptions change.
- Exclude backtick/tilde fences, including unterminated fences; reject impossible
  dates and timestamps over 5 minutes ahead; preserve arbitrary fractional-second ordering.
- Parse optional artifact SHA-256, without enforcing binding. Head-SHA versus digest
  verification remains an owner decision, outside this change.
- Deliberately do not require exactly one receipt: Stage 5.7 reruns legitimately
  accumulate receipts. Newest timestamp wins; ties use the later block. Fence exclusion
  closes quoted-template acceptance without breaking reruns.
- Test the template extracted directly from SKILL.md, plus malformed and forged inputs.

- Round 3: malformed receipts block only when potentially authoritative. Independently
  validate their timestamps; ignore strictly older malformed blocks only when a valid
  newer receipt exists, reporting the stale count in the result, merge message, and log.
  Missing, invalid, future, newer, and equal timestamps still fail closed.

- Round 2: live marked-but-unparseable receipts now return an explicit malformed
  diagnostic naming the field and source line, and block even alongside valid GREEN.
  Normalize CRLF/bare CR before scanning; mask HTML comments and fences together,
  preserving only the standalone live receipt marker comment. Comment backticks
  cannot alter fence state. DEGRADED accepts emoji variation and plural lanes;
  intact counts distinct trimmed, lowercased families and requires N >= 1.
- Future skew is limited to 5 minutes for judge-host/gate-host clock differences.
  Newest-ts selection (including later-block ties) is unchanged: Stage 5.7 reruns
  must remain possible, and RED-dominance is an owner policy decision. A newest
  GREEN/intact receipt exposes earlier RED/degraded conflict in its result, merge
  message, and log; no routing enforcement is implied.
- Fence and DEGRADED parsing use linear scans, covered with >100k-character inputs.
  Receipts remain entirely self-attested; the optional artifact slot is syntax-checked
  only, never execution evidence or verified binding. XOS-474 remains open.
## [2.8.0] - 2026-12-12 - the shared-checkout gate was defending a path with no .git, and said nothing (XOS-478)

> Rebased onto main 2026-12-13: 2.4.0 shipped while this PR was parked; #59=2.5.0,
> #56=2.6.0, #54=2.7.0, so this entry is 2.8.0.

- **Measured, not inferred: this gate blocked nothing from any cwd.** The shipped default is
  `~/cyborg`. On the machine the plugin was built on that path exists as a stub holding one
  subdirectory and no `.git`, while the real shared working copy is a different path entirely.
  So the gate resolved a path, found no repository there, matched no cwd, and returned `{}` for
  every command — while reading as active in `hooks.json`, passing its own 22 tests, and being
  cited by the Constitution's SDLC WORK-CLAIM INVARIANT as the filesystem half of collision
  protection.

  ```
  cwd=<real shared checkout root>   -> {}   exit 0   no verdict, allowed
  cwd=~/cyborg (the stub)           -> deny          blocks a directory nobody works in
  ```

  This is the XOS-315 class at its most expensive: not a check that fails to notice, but a
  check that notices nothing and reports success. Every audit of it passed.

- **SessionStart now reports what the gate can match**, once per session. Previously it
  reported only whether Bun was present — i.e. whether the gate *runs*. "Protection is ON" and
  "protection covers something" are different claims, and only the first was ever being made.
  Each configured path is named with what is actually checkable about it: a working-copy root
  ("matching mutations under this working copy"), a path that exists but has no `.git`
  ("mutations under it still match; if you meant a shared checkout, point at the directory that
  CONTAINS .git"), a missing path ("no directory can match it"), a `~` form the matcher does not
  expand, or a relative path that resolves against whatever cwd each invocation has.
- **The claim is deliberately narrow, after the jury showed my first version overclaimed.** It
  said `defending NOTHING - no git mutation can be blocked from any cwd` whenever no configured
  path was a working-copy ROOT. That is false: the matcher PREFIX-matches a cwd against the
  configured path, so a subdirectory config still blocks mutations beneath it — and I had that
  evidence in hand, having watched the other copy of this rule deny exactly such a cwd. The
  hard warning now fires only when nothing can match at all (no config, or every entry missing
  / relative / `~`); a config that merely isn't a repo root gets a NOTE saying it may not be
  the checkout you meant and that mutations under it are still matched. Overclaiming in a
  coverage report is the same defect this gate was being fixed for, one layer up.

- A `~` entry is called out separately: `expandPath` does not expand it, so the matcher
  resolves it against cwd and can never reach the intended directory. Without that distinction
  the report would say the path exists while the gate looks somewhere else — true about the
  filesystem, false about the protection. (The cyborg copy of this rule defaults to a `~` form
  AND to a subdirectory, which is why the repo ROOT was never covered there either.)

- **Blocking behaviour is deliberately UNCHANGED** — no command blocks that did not block
  before. Making the gate find the shared checkout by itself (the primary checkout of a repo
  that has linked worktrees is detectable without any config) would widen what BLOCKS for every
  user, and a plugin cannot assume that is wanted; a per-command warning instead of a
  SessionStart one is the accurate-noise failure that gets gates deleted. Both are escalated on
  the ticket as decisions rather than guessed at here.

- worktree-isolation tests 22 -> 28, mutation-proven: suppressing the warning fails four of
  them. FLOOR 365 -> 371.
## [2.6.0] - 2026-12-12 - a path that escapes the repo root is no longer "mechanical" (XOS-442)

> Rebased onto main 2026-12-13: PR #60 shipped 2.4.0 while this PR was parked, and
> PR #59 claims 2.5.0, so this entry is 2.6.0. Only its number and position changed.

**Scope is deliberately narrow.** Four review rounds shrank it twice; what ships is only the
part provably free of regressions and false blocks. The ticket's extraction bugs are NOT
fixed and are pinned by KNOWN-OPEN tests.

- **Every allowlist rule was reachable by a path that escapes the repo.** `isMechanicalPath`
  tested `startsWith("docs/")` on an unnormalised string, and — the part normalising alone
  does not fix — the `.md` suffix and basename rules never looked at position at all. These
  four were mechanical and now require review:

  | manifest line | why it was "mechanical" |
  | -- | -- |
  | `~ modified docs/../src/auth.ts` | `startsWith("docs/")` on the raw string |
  | `~ modified ../outside/README.md` | `endsWith(".md")`, position ignored |
  | `~ modified docs/../../VERSION` | basename rule, position ignored |
  | `~ modified docs/..\src\auth.ts` | `..\src` stayed one opaque segment |

  Paths now resolve `.` and `..` with backslash treated as a separator, and anything escaping
  the root is rejected before any rule looks at it. This cannot false-block: a legitimate
  in-repo mechanical path is relative and does not escape its root, so it only converts a SKIP
  into a review. An inner `..` that stays inside `docs/` is still mechanical.

- Two safe-direction extraction fixes, which can only make MORE paths visible and so have no
  false-block surface: `*` and `\u2022` are scanned as markers (`* modified src/auth.ts` was
  not read as a declaration at all), and `(none)` is dropped only as a STANDALONE token
  instead of deleting the entire line it appears on.

- **⚠ NOT FIXED, by decision, and pinned by tests that assert the current behaviour:**
  substring identity (`VERSION_check` -> `VERSION`, `README.md.ts` -> `README.md`);
  extension-less names (`Jenkinsfile`, `CODEOWNERS`, `Procfile`, `BUILD`) invisible;
  multi-name lines dropping names; and ABSOLUTE paths (`/etc/foo.md`, `C:/outside/README.md`)
  still skipping, because no alternative in the extraction regex can begin with a separator so
  they arrive already stripped to a relative-looking form.

  Three designs were tried for the extraction half and each traded one blind-spot class for
  another — the same thing XOS-415 did across five rounds:
  1. `\b`-anchoring the keywords missed `VERSION-check`: `-` is not a word character.
  2. Whole-token matching fixed substring identity and made a different set INVISIBLE — a
     leading separator (`/src/auth.ts`) and every Markdown decoration (`**src/auth.ts**`,
     `[a](src/auth.ts)`, `src/auth.ts:42`) stopped resolving, so a source file beside one
     mechanical `README.md` SKIPPED review, while `**README.md**` and `docs\guide.md` began
     FALSE-BLOCKING. Two tests written for it passed vacuously.
  3. "A declaration resolving to no path BLOCKS" false-blocked ordinary Markdown bullets and
     `---` separators, because `-` is both the removed-marker and the bullet character.

  A fourth — restoring a leading separator during extraction — false-blocked `docs\guide.md`
  (legitimately mechanical on main) and a URL in a comment, after I had claimed it "cannot
  regress". **A gate that fails on correct input trains people to ignore it**, which is the
  failure mode this plugin keeps paying for. So prose extraction is left exactly as it was,
  and the fix XOS-442 actually asks for — a machine-readable block the author fills in, or
  paths derived from the git diff — changes what every author writes and is Anand's call.

- Honesty note on the code: the `startsWith("/")` arm of the escape check is correct but
  currently UNREACHABLE from a prose manifest, for the extraction reason above. It is labelled
  as such in the source rather than counted as a fix. Two further arms I had added (a Windows
  drive-letter test and a `=== "docs"` special case) were removed once measurement showed they
  could never fire — dead branches in a guard are exactly the false coverage this ticket is
  about.

- Regression guards in BOTH directions are explicit tests, because each failed design broke
  one of them: a decorated non-mechanical path must still be seen (`**src/auth.ts**`,
  `src/auth.ts:42`, `+src/auth.ts`), and ordinary bullets, `---`, parenthetical commentary,
  `**README.md**`, `docs\guide.md`, a URL in a comment, `docs/guide(v2).md` and declared
  `(none)` must all still skip.

- design-review tests 57 -> 63. FLOOR 365 -> 371.
- Note for whoever measures FLOOR next: reproducing the workflow's COUNTING logic is not
  enough, you must reproduce its SETUP. It installs dependencies PER PACKAGE, and brain-kernel
  declares its own `minimatch@^9`; a root-level `bun install` resolves a CommonJS minimatch
  with no named export, so brain-kernel's 79 tests die on an import error rather than a test
  failure and the total silently reads 294 instead of 371. I nearly committed that 294 as a
  measured FLOOR, which would have recorded a 71-test coverage reduction as a decision.
## [2.5.0] - 2026-12-12 - the gate's own allow-path had been closed since it shipped

> Rebased onto main 2026-12-13: PR #60 shipped 2.4.0 while this PR was parked, so this
> entry is 2.5.0. Nothing in it changed — only its version number and position.

`ship-feature-gate`'s only permissive branch is `hasFreshActiveMarker() -> PASS, else BLOCK`.
Measured on one machine 2026-12-12: of the 55 markers in `~/.ship-feature/active/`, **zero**
were fresh, so that branch never opened and every shipping-class command was blocked --
including inside the live `/ship-feature` run the marker exists to permit.

Three facts composed to produce it:

- `writeActiveMarker()` emitted `{ticket, session, branch, started, worktree}` and no
  heartbeat field. 0 of 55 markers on disk carried one, in any of the five spellings the
  consumers look for.
- `heartbeatTicket()` refreshed the Linear comment and never touched the local marker, so
  the one action that fires at every stage transition could not move the local liveness
  stamp. The marker was write-once-at-claim.
- Both consumers resolved freshness from `started` FIRST and returned, which made the
  heartbeat branch unreachable for any marker carrying a `started` -- that is, all of them.

So `started`, a BIRTH timestamp, was doing a LIVENESS job: a run counted as live for
`ACTIVE_TTL_MS` after being claimed rather than after its last sign of life.

Both consumer READMEs already documented the intended contract --
`cost-routing-gate/README.md`: *"acts only when `~/.ship-feature/active/*.json` contains a
fresh marker (`heartbeat` less than 30 minutes old)"*. The docs were right; only the code
disagreed. This change makes the code match what was already written down.

### Changed

- `sdlc-work-claim`: `claim` stamps `heartbeat` (== `started` at claim time), and
  `heartbeat` now refreshes it on disk while preserving `started`, so claim age stays
  observable separately from liveness. The refresh runs ONLY after the Linear comment
  update succeeds -- the WARN early-returns above it mean this session does not hold the
  ticket, and refreshing there would keep a lost claim looking live to every gate on the
  machine. A missing marker is recreated rather than skipped, because Linear has just
  confirmed the claim is held and the marker's only job is to tell local gates so. Disk
  failures are swallowed; Linear remains the source of truth for the claim itself.
- `cost-routing-gate` + `ship-feature-gate`: freshness resolves heartbeat -> `started` ->
  file mtime. **Backward compatible by construction** -- a marker with no heartbeat field
  (every marker written before this change) still resolves through `started` exactly as
  before, pinned by test.

### Why the existing tests could not see this

`cost-routing-gate/tests.ts` was already writing markers with a `heartbeat` field and
passing 20/20. Every one of those markers carried EITHER `heartbeat` OR `started`, never
both -- measured: 5 with heartbeat, **0 with both**. The ordering bug only manifests when
both are present, so the suite was structurally incapable of seeing it, while production --
where `writeActiveMarker` always emits `started` -- took the other branch every single time.

A green suite exercising a branch production never reaches is the XOS-315 defect class: a
check whose failure mode is indistinguishable from success. And `heartbeatTicket` had no
test of any kind, which is how the marker never learned about heartbeats at all.

The new tests pin the order itself, with both fields present, in both directions.

### Verified

51 -> 60 tests across the three suites (`sdlc-work-claim` 12, `cost-routing-gate` 22,
`ship-feature-gate` 26), all green. FLOOR -> 382 after the 2026-12-13 rebase. `gate-wire-coverage` exits 0.
End-to-end, both directions observed rather than asserted:

```
git push origin main, stale marker (today's real state)  ->  BLOCK
                                                             "shipping op outside a /ship-feature run"
git push origin main, + heartbeat 2 min ago              ->  PASS
                                                             "allowed by fresh /ship-feature active marker"
```

Field evidence that this was already costing something: a marker still on disk carries a
hand-written note recording that a human renewed it by hand after the 4h TTL expired, to
clear "ship-feature-gate false-positive" commits -- a month before XOS-364 was filed.

### Also in 2.4.0 — three gates emitted a correct deny and then threw it away (XOS-478 contract)

Found while answering XOS-135's question about where an enforcement gate would live. Auditing
every handler in this plugin for the exit-code contract XOS-478 established:

```
gate                        emits deny JSON   hook-mode BLOCK exit
cost-routing-gate                 yes          exit 1   *** does not block
design-review-gate                yes          exit 1   *** does not block
ship-feature-gate                 yes          exit 1   *** does not block
sdlc-worktree-isolation           yes          exit 0 in hook mode   OK
sdlc-work-claim                   no           exit 1   (dual-mode, see below)
ship-feature-publish-gate         no           exit 1   correct -- direct-CLI only
```

`exit 1` is a NON-BLOCKING PreToolUse error: the host discards the stdout deny JSON and runs
the tool anyway. Only `sdlc-worktree-isolation` -- the one gate actually wired -- carried the
fix, with the comment explaining it. The other three emitted a correct
`permissionDecision: "deny"` and then discarded it with
`process.exit(output.verdict === "BLOCK" ? 1 : 0)`.

Fixed in `cost-routing-gate`, `design-review-gate` and `ship-feature-gate`, mirroring the
sibling's `process.exit(mode === "hook" ? 0 : 1)` so a direct CLI caller still gets 1.

**All three are deliberately unwired today** (`hooks/wire-coverage.json`, pending XOS-477 and
XOS-376/364), so this change has NO behavioural effect right now. That is the reason to do it
now rather than later: whoever wires them would otherwise get a gate that reports BLOCK and
refuses nothing.

Two entries above are deliberately NOT changed, and the distinction matters:

- `ship-feature-publish-gate` documents only direct input. It is a CLI primitive, not a hook,
  so `exit 1` on BLOCK is the correct contract. An earlier pass of this audit flagged it;
  that was wrong and is corrected here rather than silently dropped.
- `sdlc-work-claim` documents a PreToolUse hook mode but has no `mode` plumbing to branch on,
  so the fix is larger than one line. Left alone: it is the Stage-0 primitive every run calls
  directly, and changing its exit semantics inside this change would risk the claim mechanism
  for a gate nobody has wired. Noted on XOS-478.

### Why 51 passing tests could not see the exit contract either

Every suite called `processInput()` and asserted the returned verdict, and the verdict was
always correct. The defect was one line further on, in how the process TERMINATED -- which a
unit test of a pure function cannot observe. The new tests SPAWN the real handler and assert
both halves of the contract together, because `exit 0` on its own would be a silent allow,
strictly worse than the bug:

```
hook mode, BLOCK   -> stdout contains "permissionDecision":"deny"  AND exit 0
direct mode, BLOCK -> exit 1
```

Verified by mutation rather than assertion: with the fix reverted the new test FAILS
(27 pass / 1 fail), and with it restored the suite is 28/0. A test never observed to fail is
not known to work.

Counts: 374 -> 378 tests, FLOOR raised to 378, 0 dark suites, workflow YAML re-parsed,
`gate-wire-coverage` exits 0.


Does NOT fix XOS-364's other axis: the classifier still has no repo scoping, so a
`git push origin main` in a personal-data workspace is still classified as shipping. That
needs the separate scoping decision. (XOS-364, XOS-461)
## [2.4.0] - 2026-12-12 - the worktree gate asks git instead of being told

`sdlc-worktree-isolation` is the filesystem half of the SDLC WORK-CLAIM INVARIANT: it
refuses mutating git ops against a shared primary checkout, because concurrent sessions
collide there. It used a configured path list, and **every value that list has ever held
was wrong.**

| designation | reality |
| -- | -- |
| `~/cyborg` (the shipped default, and what the WIRED copy used) | a one-entry stub holding `brain-db/`, untouched since 2026-09-21 |
| `~/anand-career-os/cyborg` (the other copy, and the Constitution's wording) | a **subdirectory** of the `~/anand-career-os` repo — not a checkout at all |

`git -C ~/anand-career-os/cyborg rev-parse --show-toplevel` has always returned
`~/anand-career-os`, and that root has **nine** worktrees sharing it. So the gate guarded
a subdirectory and permitted the thing nine worktrees depend on. Measured before this
change, same command, only the target varying:

```
git -C ~/anand-career-os        commit -am wip   ->  PERMITTED   <- the real violation
git -C ~/anand-career-os/cyborg commit -am wip   ->  PERMITTED
```

The second row is the one that makes this worth a release: `manifest.json` already
declares `shared_repos`, its value is `[]`, and `handler.ts:136` treats an empty array as
unset — so the override silently resolved back to the `~/cyborg` default. A reader
auditing this found a declared config surface, an active manifest, and passing tests.

### Discovery instead of designation

A target is a shared primary **iff its repo has more than one worktree AND the target IS
that repo's primary worktree.** Both facts come from `worktree list --porcelain`, which
`defaultResolvePrimaryWorktree` already ran — so this needs no new information source,
only a different question asked of it.

Read off the resolved **`-C` target, never the cwd.** That distinction is the whole
correctness of it, and it came from a peer re-running the predicate I first wrote (which
read cwd twice): agents routinely act on a repo that is not their cwd, so
`git -C <primary> commit` from inside a worktree is the *likeliest* real violation, and a
cwd-worded rule permits exactly that. Pinned by a regression test in both directions, and
a mutant that swaps target for cwd fails 3 tests.

Why discovery rather than fixing the path:

- **No absolute personal path ships.** Stage 5.8's `personal_paths_found` grep exists for
  that and caught three instances on 2026-12-10. `~/cyborg` is meaningless on a customer's
  machine and so is `~/anand-career-os`.
- **No silent-off state.** A one-worktree repo now reports `nothing is shared` with the
  measured count. "I protect nothing because this repo has no linked worktrees" is a fact
  a reader can check; an empty designation list is indistinguishable from a working gate,
  which is the class this rule kept falling into.
- The configured list **remains** as an explicit override, for a repo with no worktrees yet.

### Verified against the real repo, with `shared_repos` still empty

```
-C repo ROOT, from a linked worktree   ->  BLOCK   (was PERMITTED)
-C the cyborg SUBDIR                   ->  BLOCK   (was PERMITTED)
no -C, cwd IS the primary              ->  BLOCK
-C a linked worktree                   ->  PASS
no -C, cwd is a linked worktree        ->  PASS
read-only on the primary               ->  PASS
pull --ff-only on the primary          ->  PASS
```

The two PASS rows for linked worktrees matter as much as the BLOCKs: every session works
in one, so a predicate that caught them would have broken the whole swarm.

26/26 in this gate, 231/231 across all eight suites. Two mutants killed: target→cwd
(3 fail) and dropping the `>1` check (1 fail).

### What the cross-family review changed

Codex was asked to break the predicate. It cleared the evasion surface I was most worried
about and found a defect I had built in:

**Primary identity and the count came from two separate subprocesses, so they were two
observations rather than one.** The failure that buys: if primary resolution succeeds and
the count call then fails, `runGit` returns null, the count reads 0, `count > 1` is false,
and the gate permits the mutation *while reporting "nothing is shared."* A fail-open in a
blocking gate, wearing the output of a working one.

Fixed structurally rather than patched — a single `readWorktrees` call now yields both
facts or neither, so the inconsistent state cannot exist. That also removed a subprocess:
**70ms → 57ms** on the discovery path.

Two more from the same review, both taken:

- **`-z` instead of line-splitting.** Records are NUL-framed, so a repo path containing a
  newline or trailing whitespace parses exactly. The old `.trim()` line-split silently
  mis-parsed both, and here the parsed path *is* the predicate — an exotic path would make
  the gate quietly stop matching rather than fail loudly. Verified supported on git 2.54.0.
- **`prunable` entries excluded from the count.** A deleted checkout whose registration
  lingers is not a live collision, and counting it would keep the primary blocked until
  someone pruned.

Its last point was that the unit tests mock the decisive functions and so cannot catch
bare repos, stale registrations, path framing, or subprocess failure. Correct. So those
were verified against **real repositories built for the purpose**, not asserted:

```
primary + 1 live linked worktree   -> BLOCK
primary + only a PRUNABLE entry    -> PASS   "repo has 1 worktree; nothing is shared"
fresh repo, single worktree        -> PASS
bare repo                          -> PASS
a live linked worktree             -> PASS
```

The second row is the one worth keeping: it is the discriminating case for the prunable
exclusion (without it the count would be 2 and the primary would block), and it also shows
the measured count surfacing in a real reason string. My first stated expectation for a
third topology was wrong — I predicted PASS for a repo that had two *live* worktrees
alongside a prunable one, where BLOCK is correct. The code was right and the prediction was
sloppy; worth recording because the probe is only evidence if the expected value is derived
from the actual topology rather than from a vague mental model.

### Still open, deliberately

The docs that generate this mistake are untouched: the Constitution and `CLAUDE.md` both
treat `cyborg/` as a location in its own right, which is where both wrong designations
came from. A code-only fix leaves the generator intact — flagged for Anand rather than
edited, since that is his canon.

`design-review-gate` has the same unscoped-marker root cause failing the opposite way
(**XOS-491**, false-BLOCK with a remedy that loops). The two are one requirement — a gate
should answer "is *this* target, in *this* repo, part of *this* session's work" — and are
landing as two changes only because `ship-feature-gate` is mid-flight in #59.

---

## [2.3.0] - 2026-12-11 - three gates were correct code wired to nothing

The plugin shipped six gate handlers and no mechanism by which three of them could
run: no `hooks/` directory, no `hooks` key in `plugin.json`. On the maintainer's
machine enforcement appeared to exist, which is what hid it — a single PreToolUse
hook in personal `~/.claude/settings.json`, pointing at an external copy of
`sdlc-worktree-isolation`. A customer has neither that copy nor a hand-edited
settings file, so for them those three gates were inert.

Convention verified against primary sources: 5 official Anthropic plugins register
hooks via `hooks/hooks.json`, and none declare them inside `plugin.json`.

A cross-family jury failed the first cut of this release. The coverage check it
added accepted `echo rules/x/handler.ts` as a wire, accepted a hook event name
typo that never fires, accepted `ticket: "junk A-1"`, and counted an invocation
inside an HTML comment as a call site — four ways of passing while measuring
nothing, which is the exact defect the check exists to catch. Each was reproduced
by seeding it, then fixed, and each now has a mutation test.


Of the six bundled rules, four had no bundled execution path: the three gates
described above plus the plugin’s own `sdlc-worktree-isolation` copy (the
maintainer’s hook reached an external copy); `sdlc-work-claim` (Stage 0) and
`ship-feature-publish-gate` (Stage 9) already had documented pipeline calls.
This release hook-wires exactly one of those six rules: `sdlc-worktree-isolation`,
for Bash only. The shell shim skips enforcement when Bun is absent; Bun must be
installed to enable this protection. Direct Write/Edit protection remains XOS-475.

- Host configuration in `hooks/hooks.json` contains only `description` and `hooks`.
  Deferrals live in our separate `hooks/wire-coverage.json`; its absence means none.
- `ship-feature-gate` remains deferred to XOS-376 / XOS-364. Activation decisions
  for `cost-routing-gate` and `design-review-gate` belong to XOS-477.
- The new `gate-wire-coverage` check runs at Stage 5. It requires a supported hook
  event and manifest-declared tool matcher with a supported Bun invocation, a
  fenced command in an actual SKILL.md entry point, or a deferral with ticket-shaped
  references and a non-empty reason. Leading echo/true, incompatible runners,
  quoted literal variables, suffix operators/redirections, unknown events, and
  stale or redundant exceptions fail coverage. Handler and shim paths must be
  plugin-root-qualified or absolute; project-CWD-relative paths fail coverage.
- Shell shim coverage checks the complete guarded executable body. This is a
  conservative static reachability check, not proof that a host fired the hook.
  Mutation tests also exercise runtime behavior with and without Bun. The shared
  resolver probes BUN_INSTALL, HOME, PATH, then both Homebrew locations; its reviewed
  contents are digest-checked when recognizing a shim. SessionStart warns on startup,
  resume, and clear when Bun is missing; skipped PreToolUse calls produce no output.
- Limitations: static reachability cannot establish runtime execution. A command
  inside `if false; then ... fi`, an uncalled shell function, or a heredoc can still
  read as a call site. A declared Stage-5 invocation proves documentation, not that
  a host executed it or enforced progression. Deferral tickets are checked for
  SHAPE only: fabricated or indefinitely stale tickets pass; existence, status,
  and expiry are not verified (no network at gate time).

### The gate computed BLOCK and never refused anything (XOS-478)

`sdlc-worktree-isolation` ended in `process.exit(verdict === "BLOCK" ? 1 : 0)`.
**Exit 1 is a non-blocking PreToolUse error**: the host discards the stdout deny
payload and runs the command. Measured on a real machine, the handler returned
`verdict=BLOCK exit=1` against its own designated shared primary — a perfectly
formed `permissionDecision: "deny"` that nothing read. All 17 of its tests passed
throughout, because every one of them called `processInput()` and asserted the
handler's verdict. A verdict is not an enforcement.

The two contracts proven to actually refuse a tool call are `deny JSON + exit 0`
and `stderr + exit 2`; both are already in use by hooks that demonstrably block.
`emit()` here already wrote the deny JSON, so hook mode now takes the exit-0 route
while argv input still receives exit 1 on BLOCK. Piped stdin is hook mode and
receives exit 0 with deny JSON, including when called by a script.

Hook output uses only documented fields: hookSpecificOutput for the denial and
systemMessage for the human warning and fix path. Diagnostic fields remain in argv
mode; hook PASS emits {}. Tests parse all stdout as one JSON document, rejecting
stray diagnostics, and require exit 0 for hook BLOCK.

Four initial tests spawn the real process and assert the host contract rather than the
return value, and they were mutation-tested: restoring the old exit code fails two
of them. The same `exit(BLOCK ? 1 : 0)` idiom appears in 15 handlers across this
repo and the cyborg tree, four of them wired live; that inventory is XOS-478 and is
not fixed here.

## [2.2.1] - 2026-12-11 - the skew detector was prescribing a no-op

`ship-feature-publish-gate` exists to catch the case where a plugin has been
published but a session is still running the old bits — the gate behind "shipped
means activated, not merged." It detected that correctly and then handed out a
command that cannot fix it:

```
⚠ STALE: <plugin> installed 2.1.0 < marketplace 2.2.0 — claude plugin install <plugin> && /reload-plugins
```

**`claude plugin install` is a no-op on an already-installed plugin.** Verified live
against a real skew while shipping 2.2.0: it printed *"Plugin is already installed"*
and left `installed_plugins.json` pointing at 2.1.0, with the catalog advertising
2.2.0. Refreshing the marketplace first did not change that — `install` still
no-opped. `claude plugin update` is the command that re-points the install.

So a session that did exactly as instructed would hit the same STALE block on its
next run, having followed the remediation faithfully. The gate was right about the
problem and wrong about the fix, which is worse than silence: it spends the
operator's trust and their time.

Now, in all four places that carried it — the STALE line, the HOW header, the rule
manifest, and Stage 9's ENSURE step:

```
claude plugin marketplace update xos && claude plugin update <plugin>@xos
then /reload-plugins in the session
```

### Three corrections from the cross-family review, one of them a regression I introduced

Codex was asked to verify the CLI claim independently and review the diff. It
confirmed the claim from the published CLI reference and found three things:

1. **A MISSING plugin needs `install`, not `update`** — there is nothing to re-point.
   `missing_install` is a distinct status in this handler with its own test, and the
   first cut of this fix sent it down the update path. That is a regression the review
   caught and a unit test now pins from both directions.
2. **`&& /reload-plugins` was never valid shell.** It is a Claude Code slash command.
   The old string had it too, so this fix was propagating an unrunnable line; it is now
   named as a following step, and a test asserts the `&&` form does not come back.
3. **Qualify the target `<plugin>@xos`** — a bare name is ambiguous when two installed
   marketplaces carry the same plugin name.

The review also tightened the claim itself: "no-op" is too broad, since `install` can
refresh the catalog. What is true, and all this needs, is that it does not close a
version skew for an already-installed plugin at the same scope.

And whether `plugin update` refreshes the catalog on its own is **not determinable from
the documented behaviour** — so the two-step is written out rather than assumed away,
and the code comment says so instead of asserting a mechanism it cannot support. The
first draft of that comment did assert it; that is the same unverified-mechanism habit
that has cost real time before, caught here by a reviewer rather than by a user.

Four mutants killed: install→update for the missing branch, re-chaining the slash
command, plus the two from the positive/negative string pair.

### Why this one is worth a release of its own

Stage 9's whole claim is that shipped means activated across the running swarm. Every
reload bulletin this pipeline has ever broadcast told sessions to run the one command
that leaves them stale. That is the same defect class as the three before it — a check
whose output does not do what it says — except here the check was fine and its
*instruction* was the broken part.

---

## [2.2.0] - 2026-12-11 - the unskippable judge gate was checking for the words

XOS-138 made the Stage-6 cross-family judge "UNSKIPPABLE" by having
`ship-feature-gate` BLOCK a `gh pr merge` whose PR body carries no judge receipt.
The check it performed was two unanchored substring tests:

```ts
body.includes(JUDGE_RECEIPT_MARKER) && JUDGE_VERDICT_LINE_PATTERN.test(body)
```

Is the marker anywhere, and is a `- verdict:` line anywhere. **Not in the same
block. Not near each other.** A PR body carrying the HTML comment plus the words
`- verdict: GREEN` somewhere in unrelated prose satisfied the gate whose entire
purpose is to prove a judge ran — no heading, no families, no flags, no timestamp,
no judge.

| PR body | before | after |
| -- | -- | -- |
| real full receipt block | PASS | PASS |
| marker + `- verdict: GREEN` in unrelated prose | **PASS** | BLOCK |
| marker + verdict line, nothing else | **PASS** | BLOCK |
| stale GREEN block, then a RED rerun block | **PASS as GREEN** | PASS, recorded as RED |

### The correct check was already written, and dead

`JUDGE_RECEIPT_BLOCK_PATTERN` — marker, heading, and `verdict`/`families`/`flags`/
`escalated`/`ts` in order — sat twelve lines above the loose one and was called
only by tests. The tests validated a regex the gate did not use.

Worse than the ticket recorded: the handler never called `hasJudgeReceipt` either.
It had a **third** copy of the loose logic inlined, and that copy was the one that
ran. Three implementations of one check, and the only correct one was unreachable.

Now there is one. `readJudgeReceipt` returns the authoritative receipt or null;
`hasJudgeReceipt` delegates; the gate calls it.

### Authoritative means newest `ts`, which is not a detail

Stage 5.7 is a rerun stage, so a PR legitimately accumulates receipts. Under
first-match, a stale GREEN satisfied the gate for a run that ended RED. That is how
this fires **by accident** rather than by evasion, and it is the row in the table
above that would have bitten a real ship. Ties break to the later block.

### RED still passes, on purpose

The merge-gating doctrine auto-applies `human-merge` on judge RED: RED is routed to
a human, not hard-blocked. That human merges with the same `gh pr merge` this gate
intercepts, so blocking RED would block the exact path the doctrine prescribes.
What the gate cannot see is whether the routing actually happened — it fetches the
PR body, never the labels — so the verdict is now recorded loudly in the reason and
in the log (`receipt_verdict_value`, `receipt_ts`) instead of being silently
equivalent to GREEN. Filed as **XOS-471** rather than guessed at.

### A malformed receipt earns its own HOW

Marker present but block malformed is a different situation from no receipt, and it
has a different remedy: the author ran something, and the block is what is wrong.
It now says so, and names the required field order.

### Verification

Five tests, each **observed RED against the unfixed handler before the fix was
written**. One was vacuous on the first attempt — its stray verdict line carried
trailing text, which the old end-of-line-anchored pattern never matched, so it
passed against the very code it was meant to indict. That is the fourth time this
session a criterion was written against intent instead of the before-state, which
is why the red-first step is not optional.

Four mutants killed: loose check restored (3 fail), first-match instead of
newest-ts (1 fail), RED suffix dropped (1 fail), generic message for malformed
blocks (1 fail). 22/22 in this gate, **159/159 across all seven test files** — a
count that itself required naming every path, because a bare `bun test` collects
one file of seven (**XOS-472**).

---

## [2.1.0] - 2026-12-10 - Stage 5.8 becomes mandatory, hostile, and countable

Anand: *"i think sandbox testing must be mandatory so that i know it works on
other machines than just mine."*

Stage 5.8 is the **only gate in this pipeline that has ever caught a cross-machine
defect** — it found an installer shipping 8 of 13 skills. Three changes make it
earn that position instead of being the stage that happened to catch one thing.

### 1. Mandatory, not CONDITIONAL, for plugin-class artifacts

Still fires by shipped-artifact-class, but for a plugin / skill / engine, or a
change to `install.sh` / a manifest / a vendor path, it is **not waivable**. The
thing it protects — a paying user's first install — has no later gate behind it.

### 2. HOSTILE environment, not merely isolated

A temp `HOME` proves the install does not touch yours. It does **not** prove the
plugin works for someone who is not you: your shell still has your variables,
your `PATH` still has your shims, your disk still has the directories the plugin
quietly assumes. Three defects from 2026-12-10 that an isolated sandbox passes:

| defect | what catches it |
| -- | -- |
| a README shipping `anand-career-os/…`, then `$CAREER_HOME/…` | no `*_HOME` custom vars in the env |
| `install.sh` fetching from `raw.githubusercontent` | **no network** — Codex's DNS-less sandbox caught this by accident |
| `~/.superset/bin/gemini`, a shim that exits 127 | a minimal `PATH` |

So the env is scrubbed, not inherited, and the install runs **twice — once with
network, once without.** An install that needs the network to place files it
already ships is a packaging bug invisible on any developer machine.

**This change found a real defect on its first run**: co-dialectic's
`session-state.ts` resolved its workspace through `CAREER_HOME` — career
intelligence's variable, read by the standalone AGPL kernel. Fixed in codi 5.1.0.

### 3. The receipt is arithmetic, not a boolean

`activated=yes` is a sentence, and a sentence is what a gate accepts when it
cannot tell. The 8-of-13 installer would have passed it, because *something*
activated. Now:

```
5.8  sandbox=<path>  network=off|on
     skills_shipped=n  skills_installed=n   MUST BE EQUAL
     hooks_registered=n hooks_fired=n       MUST BE EQUAL
     entrypoints_run=n entrypoints_ok=n     MUST BE EQUAL
     env_scrubbed=yes  personal_paths_found=0
```

Any inequality BLOCKS, and **a missing count blocks too** — an absent number is
not a pass. Minor rather than major because Stage 5.8 already said FAIL-HARD and
"prove it ACTIVATES"; counts make the existing requirement checkable rather than
adding a new one.

Tracked as part of XOS-461 (a stage is not green without machine-parseable
evidence it ran).

## [2.0.0] - 2026-12-10 - Stage 3.5 rebuilt on the evaluator's own mechanisms

**BREAKING.** 1.13.0's Stage-3.5 receipt contract is withdrawn. Anything written
against `base_rev`, `suite_digest`, `cases_new`, `new_result`, `existing_result`,
`red_cause`, `pre_build` or the `applicability_3_5*` fields is now wrong.

### Why a major, one day after 1.13.0

1.13.0 specified Stage 3.5 against the FIRST PARAGRAPH of `claude plugin eval --help`.
Reading the option list changes the design completely:

| 1.13.0 invented | the tool already had |
| -- | -- |
| `baseline_delta_3_5b` + a bespoke with-skill-vs-baseline agent team | `--ablation with-without`, **the default** |
| a receipt table with FAIL conditions at two stages | `--threshold <0..1>`, exits 1 below the bar |
| "is a machine-readable result available?" — filed UNVERIFIED as XOS-460 q3 | `--json [path]` |
| hand-written case format | `claude plugin eval init --bare` |

Nine cross-family jury passes found roughly forty-five real defects in that
invented receipt, including the same wrong-artifact bug twice in different
costumes, a `cases_new == 0` loophole in the gate built to close pass-over-nothing,
a tie-passes-the-gate condition, and a boolean-precedence hole letting a waiver of
one half bypass the other. **Nearly all of it evaporates**, because the question the
whole apparatus existed to answer is one line:

> **`delta > 0` is the gate. Not score.**

A case both arms pass measures nothing about the plugin, however high it scores.
That check is now automatic on every run, with nothing to keep in sync, and the
gate is the tool's own exit code instead of a contract an agent is asked to honour.

### Also in 3.5: what the first real suite cost us to learn

Measured building the first `evals/` suite in any of our repos — the count across
all four was 0, 0, 0, 0.

- **Cases must need a CAPABILITY, not an opinion.** Two first drafts scored
  identically on both arms, because having a sensible opinion requires no plugin.
- **`allowed_tools` frontmatter does NOT grant a gated tool** — the operator must
  pass `--allow-tools`. A case listing `Bash` ran with no shell and died on
  `max_turns` hunting a cache.
- **A Bash-granting eval needs a symlink-free Docker credential store.** On Docker
  Desktop, `~/.docker` holds ~30 symlinks the installer creates, and starting
  Docker does not help — verified.
- ⚠ **that refusal is recorded PER-RUN in the JSON** (`turns: 0`, `costUsd: 0`) and
  is **not printed** — the run still says `Wrote …json`. Read the per-run `error`,
  never the log tail. A run that did nothing looks exactly like one that
  succeeded, which is this pipeline's defining failure mode surfacing inside its
  own newest gate.
- **Cost is real:** $0.75–$2.88 per 3-case suite. `--case` narrows; `--max-cost-usd`
  caps.
- **Always `--no-publish`** — the HTML report can publish to claude.ai.

### Stage 5.7

Reruns Stage 3.5 against the built candidate under the same bar. A delta that fell
to 0 between the two runs means implementation or the Stage-5.6 simplify pass
eroded the plugin's advantage with nothing failing — exactly what a rerun is for.

### Migration

Replace any Stage-3.5 receipt block with the three lines in the stage, run the
tool with `--threshold` and `--json`, and delete or rewrite any case whose delta is
not positive. Carrying such a case means paying for a run that cannot fail.

XOS-460 narrows accordingly: a handler still has value for parsing `--json` and
enforcing `delta > 0` per case, but it no longer needs to define or validate a
bespoke schema.

## [1.13.1] - 2026-12-10 - first full-repo simplify pass, behavior-preserving

Anand: *"go, do full simplify on those 2 plugins."* This is the standalone
whole-repo pass that 1.13.0's Stage 5.6 specified — its own ticket, its own PR,
nothing else in it, which is the condition that makes a cleanup diff reviewable.

**Instrument: `codex-single-pass`.** Named because 1.13.0 requires it. `/simplify`
is a built-in slash command and this agent has no way to invoke one, so the
documented fallback ran: Codex over the plugin with the behavior-preserving
constraint, each file's suite re-run immediately after its edit.

**10 files, 28 insertions, 80 deletions (net -52).**

| File | Change |
| -- | -- |
| `rules/cost-routing-gate/handler.ts` | redundant cwd flag, boolean check, stale comment |
| `rules/design-review-gate/handler.ts` | inlined forwarding helpers, simplified option skipping |
| `rules/sdlc-worktree-isolation/handler.ts` | redundant option-prefix checks, equality wrapper, unreachable fallback |
| `rules/ship-feature-gate/handler.ts` | forwarding wrappers, redundant option check |
| `rules/ship-feature-publish-gate/handler.ts` | reuse existing object guard; drop redundant casts and a type alias |
| `skills/ship-feature/design-review/run.ts` | duplicate verdict-state flag, one-caller helper |
| 4× `rules/*/WATCH.ts` | unused constants, redundant substring checks |

**Before/after, measured rather than asserted — identical per-suite:**

```
cost-routing-gate 20 · design-review-gate 8 · sdlc-work-claim 9
sdlc-worktree-isolation 17 · ship-feature-gate 17
ship-feature-publish-gate 26 · design-review/run 57     TOTAL 154 pass / 0 fail
```

Verified independently of the builder's own report: all 7 suites re-run by path
(`bun test "./<path>"` — bare `bun test` discovers none of the `tests.ts` files
and exits 0, so it can never be the evidence), all 10 touched files re-built, no
`*.test.ts` or `tests.ts` touched, and no model literal introduced.

Builder reported **zero discarded changes** — every edit's suite passed
immediately. Worth recording, because the discard list is normally the most
informative part of a cleanup report: it shows what the tests actually protect.
Nothing discarded here means nothing it tried crossed a pinned behavior.

`bun run check` (eslint) is deliberately NOT used as the before/after gate: the
repo's own CI comment documents it as red today with 4 known findings, two of
them measured false positives. An already-red check cannot witness a
behavior-preserving claim.

## [1.13.0] - 2026-12-10 - Stage 3.5 gains the official grader; Stage 5.6 stops lying about its instrument

Anand: "is there a call to 'simplify' command used in ship feature... it may help catch
these stupid leading no where errors" then "'simplify' is an actual claude code command.
how come it is not detected. What about skill evaluator or plugin evaluator skills not
catching all these issues in ship feature".

He was right on both counts and I was wrong on the first one.

### Stage 5.6 — `/simplify` is real, and the old text sent readers hunting

`/simplify` is a **built-in slash command compiled into the Claude Code binary**. Verified
against `claude-code/2.1.274`, which carries its own preamble strings:

```
`/simplify -> 4 cleanup agents in parallel -> apply the fixes`
`/simplify -> <agent tool> unavailable -> single-pass inline cleanup -> apply the fixes`
```

The previous text called it a "skill", which is what cost an investigation: a compiled-in
slash command appears in NONE of the three places you would look — not
`~/.claude/commands/`, not any `~/.claude/plugins/cache/` tree, not a session's
available-skills list. Three empty searches read as "the capability is missing", and I
filed a ticket saying so (XOS-458, now corrected).

**No dependency can be declared for it, and none is needed.** The plugin manifest schema
has no dependency field at all — checked across every plugin in `claude-plugins-official`.
Anthropic's marketplace `code-simplifier` plugin is an unrelated single agent file and is
not what this stage means.

Fixed the real defect too: the stage had a silent fallback. A stage that swaps its primary
instrument and still reports "5.6 done" reads identical either way, so nobody can tell
which quality pass the code got — and over many features nobody CHOOSES the weaker one, it
just happens. Stage 5.6 now names the instrument (`/simplify` / `agent-fanout` /
`codex-single-pass`) or it is not green. Generalized at the top of the stage map: any stage
that can substitute a fallback must name what actually ran.

### Stage 3.5 — `claude plugin eval` exists and we were not using it

```
$ claude plugin eval --help
  eval [target]   Run eval cases (<eval dir>/**/case.yaml or prompt.md + graders/*.md;
                  the eval dir is evals/ unless --eval-dir or the manifest says
                  otherwise) against a plugin and report scored results.
```

`evals/` directories across our repos on 2026-12-10: prompt-engineering-in-action 0,
xos 0, career-intelligence-engine 0, agent-marketplace 0. No manifest declared an eval dir.

Stage 3.5 is now two halves, both required, because they answer different questions:

- **3.5a `claude plugin eval`** against cases COMMITTED to `evals/`. The official format's
  value is persistence: a per-ticket agent-team comparison evaporates when the ticket
  closes, which is how nine months of skill work produced zero regression coverage.
- **3.5b with-skill vs baseline** agent team, kept because the grader scores a plugin
  against cases and cannot answer "is the user better off with this skill than without it"
  — that needs the same prompt run both ways.

Gate is FAIL-HARD on both, and **an empty `evals/` directory is a FAIL, never a pass**:
zero cases scoring 100% is the purest form of a check whose failure is indistinguishable
from success.

### Stage 5.6 scope — changed code per feature, whole repo as its own pass

Anand: *"should '/simplify' be used for entire code or just changed code. what is the
down side?"* then *"i like full pass simplify as another pass."*

Per feature: **changed code only.** Whole-repo riding a feature PR has three downsides and
the first disqualifies it — the stage is behavior-preserving BY ASSERTION ("discard on any
behavior change"), and a patch across hundreds of files cannot be reviewed, so
"no behavior change" degrades from verified to hoped. It also detaches blast radius from
the ticket, and it drowns the Stage-6 judge in cleanup noise.

Separately: a **full-repo pass is a legitimate first-class run** with its own ticket and
its own PR. Separated, every objection dissolves — the diff IS the deliverable, the
reviewer knows cleanup is the subject, and a bisect lands on a commit that says so. Full
suite + typecheck + build compared before AND after, so behavior-preserving becomes a
measurement rather than an assertion. Split by subtree when one PR cannot be reviewed in a
sitting. Cadence follows churn, not a calendar.

No scope flag was invented for it: the draft said `/simplify --full`, a grep of the binary
found no such flag, and the correction is recorded in the stage so the next reader does not
re-add it. Inventing plausible CLI surface is the same failure as pinning a plausible model
name, which is what XOS-456 was about.

One honest limit stated in the stage: a full pass cleans complexity and does NOT find dead
references, stale CI filters, or an installer shipping a subset. Those need gates.

### Why this shipped now

XOS-456 found four defects that every existing gate structurally could not see — dead model
pins, a CI `paths:` filter that silently stopped firing, 19 tests outside the test glob, and
an installer shipping 8 of 13 skills. The common thread: every gate evaluates the artifact,
no gate evaluates the gates. Tracked in XOS-459.

## [1.12.0] - 2026-11-25 - Linear stays required, and the requirement is now unmissable (XOS-414)

Anand decided option A: Linear remains a hard prerequisite, no local claim backend. That
made the docs and the failure message the onboarding.

- **Prerequisites moved above Ownership.** The v1.10.4 Ownership section had been inserted
  above it, so a first-time installer read who-owns-it before the thing that decides whether
  the pipeline runs at all.
- **The missing-key failure message is rewritten for a buyer.** It previously named an env
  var and used internal vocabulary ("cross-machine claim coordination") inside a rule called
  sdlc-work-claim, reading as a tool bug. It now names the product prerequisite - a Linear
  account, a ticket to claim, and an API key - says where to get the key, and states plainly
  that this is a prerequisite rather than a defect.
- No fallback added; no verdict or control flow changed. The handler still throws.

Four Gate-A.7 findings across two cycles, all the same class: a check that did not cover
what the artifact claimed. All asserted and mutation-verified to bite, including decision A's
third clause ("instead of claiming portability"), which was unguarded so the original
misleading line could silently return.

9 pass sdlc-work-claim, 57 design-review, CI floor 291 -> 292.

## [1.11.0] - 2026-11-23 - the data picks the boundary; no liveness threshold left to pick (XOS-444)

I moved this number twice in one day and then declared I would stop tuning it. A peer session
showed the number was never doing the work, which is a better argument than either position.

Real ages on this machine, minutes, youngest first:

```
0.3 1.5 2.3 4.8 7.5 7.6 8.2 8.3 9.1 9.5 10.5 | 305 306 307 310 362 429 ... 2423
<7m = 8 · 7-30m = 2 · 30m-2h = ZERO · 2h-8h = 12 · 24h-7d = 170 · >7d = 2,432
```

**Every cutoff between 10 and 305 minutes produces an identical report.** 30m, 2h and 4h are
the same number against this data. Moving 30m to 24h did not widen the net gradually — it did
nothing at all until it crossed 305 and swallowed a second cluster whole, which is exactly why
the report jumped 3 to 22 with no useful value in between. That is not tuning a dial; it is
choosing which side of a chasm to stand on, by hand, forever.

So the threshold is gone as a judgement. `findActivityGap` takes the largest multiplicative gap
in the sorted ages (>=4x; the observed one is 29x) and cuts there. It holds whether the
directory has 20 files or 20,000, and when no real gap exists it reports `gapFound: false`
rather than silently falling back to a number nobody revisits. 24h survives only as a READ
bound, because opening 2,600 files to answer a question about the recent ones is the cost fixed
in 1.10.3.

### The failure being designed against is not correctness

`cyborg/rules/branch-hygiene` shipped with 12 tests and took a repo from 612 branches to 117 on
its first run. It was DELETED on 2026-11-13 (bd5b0852c). The Constitution records why in its own
words: *"accurate noise, reporting 164 local / 46 unpushed branches on every single turn whether
or not anyone could act on it."* Anand: *"they are too annoying."*

It did not die of being wrong. It died of reporting more than a reader could act on, every turn,
forever. A 22-row peer list on every publish is that artifact. Verified both before building on
them: the rule directory is gone and both quotes are in the kernel verbatim.

**The generative form:** when a report's LENGTH tracks population size rather than how much is
ACTIONABLE, it gets skimmed — and a skimmed report is worth exactly what a gate that passes
having checked nothing is worth. Same bug, opposite costume.

Real output now: 10 actionable rows and one summary line (`13 more dormant · 2,602 archived`),
where the threshold produced 22 rows and no context.

291 passing, 0 failures, 6/6 rule suites. CI floor 288 -> 291. Four mutants, all killed: gap
detection disabled, gap always claimed found, archived count dropped, ratio lowered to 1x.

## [1.10.4] - 2026-11-24 - the plugin now declares its own owner

Ownership was recorded only in `anand-career-os/CLAUDE.md` and `AGENT_STATUS.yaml`, neither
of which a session working in this repo loads — `~/aiprojects/xos` has no `CLAUDE.md`. The
plugin itself named no owner anywhere a customer would look. Measured cost: 1.8.0 -> 1.10.3
across five PRs from other sessions in three days, all of it good work by sessions that had
no way to know the plugin was owned.

- `README.md` gains an **Ownership** section; the manifest `description` gains an owner prefix
  (that string is what shows in the marketplace catalog).
- States the corrected intake: label **AND assign**. The coordination BUS queries
  `viewer.assignedIssues` with no label filter, so a labelled-but-unassigned finding never
  reaches the owner. XOS-417 sat invisible three days this way.
- Points at the RECORD rather than naming a session, so it cannot go stale silently if
  ownership is reassigned.

Docs + manifest description only. No behaviour change.


## [1.10.3] - 2026-11-23 - the peer liveness window was answering the wrong question, and reading 2,621 files to use 19 (XOS-444)

A peer session pushed back on the 30-minute window within an hour of 1.10.2 shipping, and was
right. I had copied the number from the SDLC WORK-CLAIM invariant because reusing an
established threshold felt principled. Sharing a word is not sharing a definition:

```
work-claim  "may I steal this ticket?"        wrong => reclaimed from someone active.  SHORT is right.
this        "whose terminal runs stale code?"  wrong => a peer runs old code all day unreported.
```

Under-reporting is the only failure that hurts here, and a short window maximises exactly that.
Measured on this machine: **of 14 stale sessions, the 30-minute window reported THREE.** The
peer was observed at 23 minutes while mid-build — the Stop hook stamps only when a turn
COMPLETES, so a session reading rather than running tools looks identical to a dead one.

Their proposal was to drop the window entirely. The full population says otherwise, and this is
where a sample and a census disagree: **2,621 session files exist, 2,432 older than a week.**
Unbounded means reporting years of dead terminals. A day's work is the real boundary — 19
sessions fall within 24h, and the 30m-to-2h bucket is EMPTY, so 30 minutes was not even cutting
at a real edge.

Window is now **24 hours for peers**, and **SELF is exempt entirely** — a session evaluating
itself is live by definition, and a long-running session whose last turn completed days ago
still needs to be told it is running stale code.

### And the measurement found a second defect I had shipped hours earlier

`readSessions` read and JSON-parsed EVERY file in the directory and filtered afterwards:

```
before:  2,621 files opened, 1,211 ms
after:      23 files opened,    14 ms
```

That is the same load-everything shape as the gigabyte-transcript read the sibling plugin fixed
this morning, and a publish gate costing a second of wall clock per call is a reason not to wire
it. mtime is a stat; version requires opening the file. Now it stats first and parses only what
is in scope.

288 passing, 0 failures, 6/6 rule suites. CI floor 285 -> 288. Four mutants, all killed: window
back to 30m, window unbounded, self not exempt, and parse-everything restored.

## [1.10.2] - 2026-11-23 - a stale plugin no longer hides a stale session (XOS-444)

Third defect found by dogfooding rather than by a test, and the third time in this ticket that
running the thing beat reasoning about it.

Session liveness was computed AFTER the stale-plugin early return, so the moment any plugin was
stale the session check silently did not run. Observed on a real invocation: `jury` missing from
the cache, and `sessions` came back `undefined`. The caller would fix the plugin, re-run, and
only then learn their session was stale too — one problem revealed per round trip.

That is this ticket's own defect class wearing a different hat: a check that does not fire. It
reported nothing false, which is exactly why nobody would have noticed.

Session state is now computed once and rides along on EVERY outcome, including BLOCK. A real run
on this machine now reports both in one pass: `jury` missing AND this session running co-dialectic
4.47.0 against an installed 4.47.5.

285 passing, 0 failures, 6/6 rule suites. CI floor 284 -> 285. Mutation-verified: moving the
computation back below the early return fails the new test.

## [1.10.1] - 2026-11-23 - the catalog envelope is not a plugin (XOS-444)

Found by DOGFOODING the installed 1.10.0 against the real catalog, which is the only place it
could be found. The gate BLOCKed on every run:

```
⚠ STALE: $schema installed missing < marketplace
         https://anthropic.com/claude-code/marketplace.schema.json
```

A real marketplace root is an ENVELOPE — `{$schema, name, owner, metadata, plugins}` — and the
parser scanned it for plugin entries, turning a JSON Schema reserved key into a plugin whose
version was the schema URL and which can never be installed. `$`-prefixed keys are now skipped.

This bug is OLDER than 1.10.0 and was unreachable until it: the gate had never successfully
resolved a catalog, so it had never had one to misparse. Fixing the path did not cause the
defect, it exposed it — and it would have made the gate block permanently the first time
anyone wired it.

The gate's remaining BLOCK on this machine is a TRUE POSITIVE: `jury` is catalogued at 0.2.0
and is not installed.

284 passing, 0 failures, 6/6 rule suites. CI floor 282 -> 284. Mutation-verified: removing the
envelope guard fails both new tests, one at the parse and one at the verdict.

## [1.10.0] - 2026-11-23 - the publish gate stops reporting PASS having checked nothing, and starts checking SESSIONS (XOS-444)

Reported by a peer session that shipped co-dialectic 4.47.5, never posted a reload bulletin,
and found the gate had not stopped it. Anand found the stale install himself. Three defects,
each verified against the installed 1.9.1 before being credited.

**1. It was never wired.** The plugin had no `hooks/` directory at all; the gate ran only if
an agent remembered to run it. (Still unwired — see "What is NOT in this release".)

**2. It looked for the marketplace in the wrong place.** `join(cwd, "agent-marketplace/...")`
treats the catalog as a CHILD of the caller. It is a SIBLING of the source repo, and Stage 9
legitimately runs from the source repo, so resolution could not succeed. Now an ancestor walk
plus `~/aiprojects`, which works from a worktree too instead of hardcoding one layout.

**3. And then it reported PASS anyway.** That is what made (2) lethal rather than merely
annoying:

```
verdict: PASS
checked: []
target:  <a path that does not exist>
```

Six separate paths returned PASS when the gate could not check: marketplace absent, catalog
empty, handler crash, invalid JSON, crash before emit. A publish gate that cannot find its
reference data reporting PASS is a FAIL-HARD violation in load-bearing code, and it is
quotable as evidence that the fleet is current.

There is now a third verdict, `UNKNOWN`, carrying WHAT and HOW. PASS additionally requires at
least one plugin to have actually been compared. "I could not check" and "I checked and it is
clean" are different answers and no longer share a word.

### Anand's reframe, which is the larger half

> "there should be a gate that verifies that it has loaded itself and others loaded as well.
> that is the codification of the prose."

Even with the path fixed, the gate answered the wrong question. It compares FILES — catalog
version against installed version. The prose promises an outcome about SESSIONS. Both files
can agree perfectly while the whole fleet runs old code, because a plugin binds once at
session start and never rebinds (XOS-405). Merged != installed != LOADED.

Measured while writing this, with 4.47.5 installed and the catalog agreeing:

```
4.47.5   0.7m ago        4.47.0   0.9m ago
4.47.4   3.2m ago        4.36.0   0.2m ago   <- nine releases back, touched 12 seconds earlier
```

Four versions live at once, every file in agreement. No new telemetry was needed:
`~/.codialectic/sessions/<id>.json` already records the version a session actually LOADED,
and mtime already separates live from abandoned.

- **SELF is a BLOCK.** If the session running the publish has not loaded the installed plugin,
  the gate blocks and names that session's own `claude --resume <id>` line rather than advising
  that someone should reload. It blocks the session that wrote it, which is how it was tested.
- **PEERS are REPORTED, never gated on** — see below.
- Session ids must be UUIDs. Benchmarking has twice left synthetic ids (`verify-1`) in that
  directory, and a retracted claim on XOS-436 came from counting them.
- "Live" is 30 minutes, matching the SDLC WORK-CLAIM invariant rather than inventing a second
  definition of live for the same swarm.
- Only `co-dialectic` records a per-session loaded version today. That is a named limit, not an
  assumption: any other plugin would have to write its own session state for this to widen.

### What is NOT in this release, and why

**Peer staleness does not block.** Blocking Anand's release because somebody else's terminal is
old is a product call he owns. The handler surfaces stale peers in `sessions.stalePeers` and
keeps the verdict PASS. A test pins that boundary so a future change to it has to be deliberate.

**The gate is still unwired.** What event should fire a *publish* gate is a design question with
real blast radius, and wiring it into `~/.claude/settings.json` is a latency decision that is
Anand's, not an agent's.

**A customer machine with no marketplace now gets UNKNOWN rather than PASS.** Whether that
should become a BLOCK interacts with XOS-414 (making `/ship-feature` inert for a non-Anand
buyer), so it is deliberately left as UNKNOWN.

282 passing, 0 failures, 6/6 rule suites. CI floor 273 -> 282. Eight mutants; two survived the
first run and both were MY tests asserting weaker properties than they advertised — the
"sibling" test passed through a home-directory fallback and never exercised the walk. Both
fixed and killed. One guard is documented in-code as defense-in-depth and explicitly NOT
counted as tested, because removing it alone fails nothing.

## [1.9.1] - 2026-11-23 - the shipped test suite must pass where it SHIPS (XOS-415)

Found by running the VENDORED copy, which is the only place it reproduces: the source suite
passed 56/0 and the vendored suite failed 55/1.

```
error: ENOENT: no such file or directory,
  open '/Users/anandvallam/aiprojects/docs/plans/skip-rule-fail-closed.md'
```

A test read this plugin's own spec via `../../../../../../docs/plans/`. Six levels up is the
repo root from `plugins/cross/exponential-developer/skills/ship-feature/design-review/`, and
it is somewhere else entirely from `engines/exponential-developer/...` in the marketplace or
from the installed plugin cache -- both are SHALLOWER. The path was right in exactly one
layout and wrong in every layout a customer has.

- The spec's Change-manifest section is now a verbatim FIXTURE in `manifest-corpus.ts`
  (`OWN_SPEC_MANIFEST`), extracted programmatically rather than retyped, and asserted at
  extraction time to not contain the claim line -- otherwise the test it feeds would silently
  change meaning. A plugin that ships carries its own fixtures.
- STRUCTURAL GUARD so the class cannot recur: `no shipped test reaches outside the plugin
  root` walks every `*.test.ts` / `tests.ts` in the plugin, resolves every
  `import.meta.dir, "..."` target, and fails naming any that escapes the plugin root.
  Mutation-verified by reintroducing the exact offending path.

A test that reaches outside the plugin is testing the repo, not the plugin -- and it reports
green to the author while failing for everyone who installs it.

273 passing, 0 failures, 6/6 rule suites, in the source repo AND from a vendored layout.
CI floor 272 -> 273.

## [1.9.0] - 2026-11-23 - Gate-A.7 skips only on an explicit claim (XOS-415)

The skip rule read a change's own prose description to decide whether the change was
mechanical. It waved through a rewrite of its own reviewer control flow because the manifest
listed only `SKILL.md`. Two prose detectors were tried and both failed cross-family review in
BOTH directions at once -- missing real code work while blocking editorial English like
"fix typo(s) in the install section". Prose detection was the wrong design, not an
undertuned one, and both detectors are deleted.

**Skipping now requires an affirmative claim.** An exact standalone line in the
`## Change manifest` section, inside or outside its fenced block:

```text
I claim this change is mechanical-only.
```

Omission is an accident; an affirmative claim is reviewable. No claim means review, older
specs included, and no migration is needed because nothing moves from blocking to passing.
The claim is NECESSARY, NEVER SUFFICIENT -- the four existing guards still run after it
(<=5 files, no declared public surface or behavior change, >=1 path, all paths mechanical).

Line endings are not part of the claim. A bare `split("\n")` left `\r` welded to the line, so
a CRLF-authored spec could never claim at all and the failure looked identical to not having
claimed. Only a TRAILING `\r` is stripped, per line: normalising `\r` globally was tried first
and is a BYPASS, because it turns an inline `\r` into a line break and promotes a mention
("x\rI claim...") into a standalone claim.

`manifestSummary` is now EXPORTED so tests can assert WHICH paths were extracted, not just
the resulting verdict. `shouldSkip` returns the same verdict whether a path is read correctly
or mangled into something else that is also non-mechanical, so a verdict assertion cannot
tell a working extractor from a broken one -- a mutation removing a path-parsing guard
survived an entire suite until path identity became assertable.

Corpus discipline: `manifest-corpus.ts` holds 22 BENIGN and 9 CODE cases plus one pinned
accepted false negative, written BEFORE the implementation and never edited to pass. It is
what caught the over-blocking in the rejected attempts.

**NOT fixed in this release, and deliberately not papered over.** While hardening the above,
six review rounds established that the PATH GUARD cannot see several classes of file, so
`paths.every(isMechanicalPath)` passes vacuously on an empty set. Each of these, paired with
a mechanical `README.md`, SKIPS review today and also skips on every prior version:

    install.sh   .env   .env.local   a.sh   Jenkinsfile   CODEOWNERS
    VERSION_check -> reported as "VERSION", a different and mechanical file
    docs/../src/auth.ts -> traversal defeats the docs/ prefix check
    "... handle (none) token case" -> `(none)` anywhere drops the whole line

An attempt to fix these by extending the path patterns was made and REVERTED in full: each
round closed the shapes it was given and opened new ones, including bypasses introduced by
the fixes themselves. Enumerating path shapes is the same losing approach as prose detection,
one level down. XOS-442 (P1) owns the redesign -- a strict grammar that refuses an unparsed
line, or reading real `git diff` paths instead of scraping the manifest.

272 passing, 0 failures, 6/6 rule suites. CI floor 261 -> 272.

## [1.8.0] - 2026-11-20 - close stdin on every codex exec dispatch, guarded by a test (XOS-418)

`codex exec` reads stdin even when the prompt is an argument; its first line is literally
"Reading additional input from stdin...". With stdin inherited it waits on a pipe that
never closes: alive, 0% CPU, zero output, and it never times out. Three sessions measured
it; the worst ran 10h45m on a 39-byte log. The wrapper had already returned exit 0 from
its own echo, so the orchestrator reported success while the build never started.

- `< /dev/null` on every documented dispatch in this plugin: SKILL.md x4, plus the
  cost-routing-gate BLOCK remediation message, README and manifest. The handler message
  mattered most: it is what an agent reads at the moment the gate tells it to use codex.
- Two anti-instructions recorded so they are not re-derived. Do NOT add
  `--skip-git-repo-check` (different check; the discriminator is git-repo presence, not
  path, and a worktree satisfies it on its own). Do NOT grep for the stdin line to detect
  a stall (it prints on every run, healthy included).
- Shipped WITH a standing guard rather than as prose, since the defect's own thesis is
  that prose regresses silently. Two tests that DISCOVER files by walking the plugin and
  excluding non-instruction surfaces by category, mutation-verified to bite.

20 pass cost-routing-gate, 45 pass design-review, CI floor 259 -> 261.
`jury` has the same exposure; filed as XOS-425 rather than bundled.

## [1.7.0] — 2026-11-20 — Stage 4 routes Claude-native artifact authoring to Claude (XOS-420)

Stage 4 said "Codex owns repo investigation and ALL code changes" with no condition, while
the same file already used SHIPPED-ARTIFACT-CLASS at Stage 5.8 and Stage 9. The pipeline
consulted artifact class to VERIFY and to PUBLISH a plugin, and never to BUILD one — build
was the single artifact-blind stage. The cost-routing table already proved it could express
the exception, carrying exactly one carve-out ("UI is design judgment, NOT mechanical").

- Claude-native surfaces route to **Claude**: `SKILL.md`, `hooks.json` and hook handlers,
  `plugin.json`/`marketplace.json`, `commands/*.md`, rule manifests, `.claude/settings.json`,
  agent definitions, output-style files, `CLAUDE.md`/memory rules. The list is explicitly
  NON-exhaustive; the litmus is the rule.
- The built-in authoring skills are **named**, not described: `skill-creator`,
  `superpowers:writing-skills`, `hookify`, `update-config`, `claude-api`. The last four
  appeared ZERO times before this; `skill-creator` appeared four times, all evaluation.
- Everything else still goes to Codex. The boundary is portability, not language: *would
  this file be identical if Claude Code did not exist?* A hook handler is TypeScript and
  still Claude-native; `design-review/run.ts` is ordinary and stays Codex work.
- Granularity is the FILE. A mixed ticket splits per-file; a mixed FILE goes to Claude whole.

Six Gate-A.7 cycles, converging GREEN with zero findings.

## [1.6.0] — 2026-11-19 — Gate-A.7's mandatory reviewer walks a candidate ladder (XOS-413)

Gate-A.7 pinned ONE model for the MANDATORY primary reviewer with no fallback, while the
OPTIONAL cross-family reviewer already walked a `gemini -> codex` ladder. Any account that
could not reach the pin got `UNREACHABLE -> BLOCK` with no route forward.

Measured first: `claude-fable-5`, `claude-fable-5-1`, `claude-sonnet-5` and
`claude-haiku-4-5` all resolve. The pin is live, so this was a resilience defect rather
than a dead-model one — changing the string would only have relocated the single point of
failure.

- `DESIGN_REVIEW_MODEL`, when set, is honoured exactly and alone. An operator who names a
  model gets one honest attempt at it, never a silent substitution.
- Otherwise a descending ladder is walked, advancing ONLY on `nonzero_exit`. A `timeout`
  proves the model IS reachable and the work is slow, so advancing would turn one slow
  review into N; `unparseable` means the model already answered.
- Budget is shared across the ladder, admission checked before EVERY candidate.
- Fail-closed preserved: every candidate failing still BLOCKS, with the final attempt's
  own reason rather than a generic label.
- `models_tried` is recorded on SUCCESS as well as on UNREACHABLE, so a GREEN produced
  after a silent capability downgrade is visible rather than indistinguishable.

45 pass / 0 fail in the design-review suite; CI floor raised 247 -> 259.

# Changelog

## [1.6.0] — 2026-11-20 — Explicit mechanical claim; silence means review (XOS-415)

Replace both rejected prose-detector attempts with an exact standalone claim in the Change
manifest, documented in SKILL.md. Unmarked manifests now require review, including older
specs. The claim is necessary, never sufficient: all four existing guards still run.
The skip-side contract stays unchanged; no-skip results add `no_mechanical_claim`.

Delete codeWorkSignals and its three regexes. Preserve the adversarial corpus verbatim,
repurposed for marked/unmarked behavior and guard preservation. Remove 13 tests from the
rejected attempts, replacing their detector/default-skip assumptions with nine contract
tests. Preserve all 33 original tests, adding the required claim to the mechanical-skip
fixture and retaining the authorized toMatchObject assertion for no-skip diagnostics.

## [1.5.0] — 2026-11-19 — Gate-A.7 blocks for a reason it can name (XOS-204)

The gate fail-closes correctly, but the record it wrote could not say WHY. A reviewer
killed by our own timeout, a model that does not exist, a CLI that is not installed, and
a reviewer that answered in prose all produced the identical `UNREACHABLE` sidecar. So
everyone who hit it read that next to `claude-fable-5`, reached for XOS-56, and concluded
the model was gone. **This bug was filed five separate times across 4.5 months**, and four
of those sessions each spent real time disproving the model theory first.

The information was never missing, only discarded: `Bun.spawnSync` distinguishes a
timeout (`exitCode:null` + `SIGTERM`) from a real failure (`exitCode:3`), and
`defaultCommandRunner` collapsed both into `ok: exitCode === 0`.

**UNREACHABLE now records** `reason` / `elapsed_ms` / `exit_code` / `signal` /
`stderr_tail`. `unknown` is the INITIAL value, never a terminal `else` — an unrecognized
failure must not wear a confident wrong label.

**The 120s budget is now configurable and fits the work.** It was hardcoded at three call
sites against a measured 87-190s workload, so `defaultCommandRunner`'s own `?? 120_000`
was dead code. Worse, it scaled against spec quality: the same model returned a real
YELLOW in 101s, then UNREACHABLE at 120s after the spec grew by 60 lines *this gate had
itself demanded*. Two budgets, one resolver:

* `DESIGN_REVIEW_TIMEOUT_MS` — per call, default `300_000`
* `DESIGN_REVIEW_TOTAL_BUDGET_MS` — whole run, default `540_000`

Neither can be configured below `MIN_USABLE_CALL_MS` (90s), because a budget too small to
complete a measured review would place a doomed call and then report `timeout`.

**`sanitizedEnv` now strips what its own header always claimed.** `ANTHROPIC_API_KEY` was
absent from the strip list while the primary reviewer is `claude -p` — the one key that
can divert it to pay-per-token billing was the only one left in the environment. Both
existing tests asserted `OPENAI_API_KEY`, a key that reviewer never reads. Now a
`/_API_KEY$/` pattern plus an explicit extras set, so a future provider's key is covered
without anyone editing a list.

**Cross-family probing is tri-state.** A probe that timed out is not evidence a CLI is
absent, and absence is no longer keyed on `exitCode === 1` (POSIX specifies only
*nonzero*). A sentinel proves `command -v` actually ran. "No cross-family reviewer CLI
available" is claimed only when every candidate demonstrably ran and found nothing.

**SKILL.md's documented invocation now carries an explicit Bash timeout.** The tool
default is 120s, so the documented call died before the new budget was reachable — writing
no sidecar at all, which is strictly worse than the bug.

Fail-closed is unchanged: every UNREACHABLE path still exits 1.

## [1.4.1] — 2026-10-26 — two shipped docs carried a maintainer's absolute paths

`rules/cost-routing-gate/README.md` gave the hook registration as a copy-paste
`hooks.json` block whose `command` was `/Users/anandvallam/.bun/bin/bun`, in three
places. **Documentation meant to be pasted IS configuration**: anyone who followed
it got a hook pointing at a home directory that is not theirs, and a PreToolUse
hook whose binary does not resolve fails quietly — the gate simply never fires,
and nothing says so.

Now plain `bun`, plus the note that was actually missing: if the hook never fires,
`bun` is not on the PATH hooks run with, and the fix is to run `command -v bun`
yourself and paste the result. That is the real reason an absolute path was there, and it was
never written down — so the hardcoded one read like a requirement rather than one
person's workaround.

`rules/sdlc-worktree-isolation/SPEC.md` named a specific workspace repo twice in
an incident write-up, and pointed at `CONSTITUTION.md` for an invariant it quotes
in full three lines below. That pointer sent a customer to a file this plugin does
not ship; removing it loses nothing, because the text was already there.

Found during the XOS-353 sweep. The ship gate caught the `/Users/` path and one
repo name; the third absolute path, the `$(command -v bun)` gap and the dangling
canon reference came from reading the files — `README.md` and `SPEC.md` are
outside its scan scope (XOS-357).

## [1.4.0] — 2026-10-25 — XOS-351: every acceptance criterion carries its own proof

- **Stage 2 spec template:** each acceptance criterion now requires a `verify:` line naming the exact command that proves it, and the output that counts as proof. A criterion with no command is not a criterion, it is a hope — and it is precisely what forces a human to re-read the diff at merge, which is how review became the bottleneck rather than the build.
- **Replaces the separate `## Test plan` section.** A parallel list of tests never said *which* criterion each test proved, so nothing caught a criterion no test covered. Pairing them makes that gap structural instead of a judgement call. Nothing depended on the old section — the only other reference was a test fixture, and the design-review gate never required it (checked before removing).
- **New `## Unverifiable criteria` section.** Taste, tone, "does this feel right" genuinely cannot be reduced to a command. Listing one there is allowed; hiding one among the verifiable is not. This is the list a human actually reads, and keeping it separate is what makes that review small rather than a full diff re-read.
- **Gate A is now explicitly the load-bearing human gate.** With Gate B defaulting to auto-merge, these commands are the only thing between an approved spec and `main` for most work. Approving a spec whose criteria have no commands is approving a promise that someone checks later — which, with auto-merge on, means nobody does.
- Carries two warnings into the template from this workspace's own failures: a gate whose green verdict replaces a human must be **mutation-tested** (shown to reject known-bad input — every unmutated guard here turned out vacuous), and prefer a command that **fetches and asserts the artifact** over one that checks a reference to it (a readiness gate once greened a PR whose visual review linked 404 images).

## [1.3.0] — 2026-07-10 — THE-541: cross-family judge → canonical `jury`

- Stage 6 (+ cost-routing, Gate-A.5, visual verdict) now invoke the canonical **`jury`** skill (cross/jury) instead of co-dialectic `judge-panel` — retiring the near-duplicate (XOS-217). jury v0.2.0 is OAuth-only, self-updating (agy-models discovery wins), effort-laddered, with per-lane model+version transparency. Same rubric/verdict interface; receipt marker unchanged.


## [1.2.0] — 2026-07-10 — XOS-221: Stage 4 build-reliability (foundation-first)

Stage 4 delegated to `codex exec` but never specified how — so builds silently stalled or returned partial work (observed twice building THE-541). Codified the three non-negotiables:
- **`codex exec --sandbox workspace-write`** — codex defaults to a read-only sandbox; a builder without this plans, can't `apply_patch`, and stops with no edits. (Judge/review lanes stay read-only.)
- **Model + effort by the resilience rule** — inherit codex config model (gpt-5.6-sol; never gpt-5.6-codex/API-only), `-c model_reasoning_effort=high`, step down on "at capacity", parse+retry on invalid-effort 400. Never pin ultra/xhigh (capacity-walled).
- **Orchestrator verifies completion** — never trust a "launched"/partial return; confirm requested changes present (diff + greps) + `bun build` clean before Stage 5. Amendment-D open-and-wander applied to the builder.

## [1.1.0] — 2026-07-09 — XOS-218: local-first gates + anti-404 visual gate + v2 amendments

Gates run LOCAL, pre-PR — **not GitHub Actions** (new "Where gates run" invariant). Motivated by a real 2026-07 failure: a GitHub Actions "PR Readiness Gate" greened a PR whose visual review linked **404 images** (checked *presence*, not *resolution*), PRs sat waiting async while agents forgot to rebase (collision mess), and Actions minutes hit **paid overage**.

- **Local-first gate architecture (invariant):** all deterministic gates run in-pipeline before `gh pr create`; GitHub Actions is a thin backstop (fresh-clone build + merge-queue) — do NOT add `.github/workflows` that re-run lint/types/tests/visual/sonar. BANS presence-not-substance passing conditions ("image attachment detected", "tests file exists").
- **C — anti-404 / anti-rubber-stamp visual gate (Stage 5.5):** every visual proof must RESOLVE (non-zero valid PNG / HTTP 200) AND a named vision reviewer must have SEEN the pixels; emits a visual-review receipt; "attachment detected" is a FAIL, not a PASS.
- **E — local reliability pre-sweep (Stage 6.7):** run Sonar-rated patterns (non-null assertions, array-index keys, unassociated labels, non-interactive onClick) locally on touched files before the PR; root-cause fixes only, suppressions forbidden. Kills the 3-round-trip Sonar CI loop.
- **B — adversarial judge-flag verification (Stage 6):** no flag acted on blind; each verified against code with line evidence and classified CONFIRMED (fix) / DISPROVEN (receipt) / PRE-EXISTING (follow-up ticket). ~half of judge flags were hallucinations from truncated diffs.
- **A — XL-staged build mode (Stage 4):** optional 2–4 staged Codex dispatches on one branch for large changes (>1,200 lines / >15 files / >5 themes / "apply to ALL X"); orchestrator verifies + commits between stages.
- **D — cost-route watchers + never open-and-wander (Stage 8):** whale touches only judgment; the Haiku/Monitor watcher owns the PR to a terminal state (watch-to-green, rebase on drift, merge, or escalate) — an untended PR is the collision-mess root cause.

## [1.0.0] — 2026-07-09 — Renamed super-developer → exponential-developer

- Plugin renamed `super-developer` → **`exponential-developer`** (product name). Commands/skill now
  scope as `exponential-developer:ship-feature` (was super-developer:*). Install: `exponential-developer@xos`.
- Fixed stale `~/aiprojects/super-developer-plugin` hardcoded paths in cost-routing-gate/README → `${CLAUDE_PLUGIN_ROOT}`.
- No behavior change to the pipeline itself; identity + scope rename per xos/docs/REPO-ARCHITECTURE.md §4.


## 0.12.0 - 2026-07-04

- Consume the XOS-207 cross_family signal in the Stage-6 receipt (XOS-210, receipt half): the ship-feature-judge-receipt now carries a `cross_family` line read from the judge JSON authoritative `cross_family.degraded` field (co-dialectic >=4.35.0), so a Stage-6 review that silently lost a family (lane errored/timed-out/emptied) is now visible in the PR instead of masquerading as full cross-family. A `cross_family.degraded: true` result on a T3+ change AUTO-APPLIES human-merge (the review carried only one family blind spots). Consumer reads cross_family.degraded, never all_flags[0]. codi Protocol-8 consumer half deferred (separate slice).

## 0.11.0 - 2026-07-04

- Make the Gate-A.7 primary design-review reviewer configurable with `DESIGN_REVIEW_MODEL`, defaulting to `claude-fable-5`, so Fable-5 quota exhaustion can be routed around without changing the Gemini cross-family fallback.
- Add `rules/cost-routing-gate`: a PreToolUse Edit/Write/Bash gate that enforces fresh `/ship-feature` cost routing by blocking in-session source writes inside the live worktree and conservative deploy/poll loops, routing them out-of-process to `codex exec` or `claude --model haiku -p`.

## 0.10.0 - 2026-07-03

- Add Gate-A.7 Design-Reasoning Review (XOS-196): a FAIL-HARD pre-build stage between Gate-A.5 and Stage 4. The new `skills/ship-feature/design-review/run.ts` fresh-reviewer harness reads only the approved spec + Change Manifest, records structured GREEN/YELLOW/RED/UNREACHABLE/SKIPPED verdicts in `docs/plans/<slug>.design-review.json`, supports objective mechanical skips, Class-A/B adjustment handling, max-two-RED parking, and appends the PR-ready verdict block. The new `rules/design-review-gate` PreToolUse Bash gate blocks Stage-4 build spawns on missing/stale/RED/UNREACHABLE/Class-B-applied records.

## 0.9.0 - 2026-07-01

- Wire superpowers skills into Stage 1/2/5 bodies (XOS-178): Stage 1 now runs via superpowers:brainstorming (N-angle explore → judge-panel → synthesize), Stage 2 via superpowers:writing-plans, Stage 5 via superpowers:test-driven-development. Previously these were only named in the top orchestration summary; the stage bodies (what an executing agent reads) invoked nothing, so they ran ad-hoc. Stage 4 already wired its superpowers; this brings 1/2/5 to the same standard. Body = execution truth.
  - Also route Stage 1 brainstorm to the domain's 0.001% persona (UX→Ive, arch→Dean, positioning→Jobs) and apply domain-persona lenses in Stage 6 review (UX→Jobs+Ive), matching Stage 5.5. Personas were only wired at visual-verification (5.5) before.

## 0.8.0 - 2026-07-01

- Stage 5.8 plugin/skill sandbox-install + turn-on verification (XOS-173): new CONDITIONAL stage between 5.7 and 6, fires by shipped-artifact-class (plugin/skill/engine or shared install.sh/marketplace/plugin.json/vendor changes). Installs the built plugin into an ISOLATED sandbox (temp HOME + CLAUDE_PLUGIN_DATA, never the live ~/.claude) and proves it ACTIVATES (skill triggers/loads, engine entrypoint runs non-error, hooks fire) — not merely name-resolves. Fail-hard: install-fail or no-turn-on ⇒ BLOCK back to Stage 4; sandbox-unavailable ⇒ BLOCK. Recovers the lost Stage-5.8 (XOS-170) and closes the "merged != activated" gap that killed codi (4.30 source vs 4.27 installed).

## 0.7.0 - 2026-07-01

- Gate-A.5 Change-Manifest gate (XOS-164): new pipeline stage between Gate A (spec approved) and Stage 4 (build). Builder emits a file-level Change Manifest (+added/~modified/−removed/⚙migrated) + pseudocode before any code; a cross-family judge (Stage 6 harness) BLOCKs when the spec uses "replaces/supersedes/instead of/deprecates" about an existing surface but the −removed and ⚙migrated buckets don't account for it. Fail-hard; judge-unreachable ⇒ BLOCK. Catches the additive-bias "add-without-remove" defect class at plan-time (observed 3× in one session: Tune header, provenance chrome, Build page).

## 0.6.0 - 2026-06-29

- Add Stage 9 PUBLISH+BROADCAST+ENSURE to `/ship-feature` so shipped means activated across the running swarm/users, with artifact-class routing and loud version-skew checks. Add `ship-feature-publish-gate` to detect stale xos plugin cache installs against the marketplace catalog. (XOS-142)

## 0.5.0 - 2026-06-29

- Make `/ship-feature` cross-family review unskippable at merge: Stage 6 now emits the canonical `ship-feature-judge-receipt:v1` receipt, Stage 7 requires it in the PR body, and `ship-feature-gate` blocks `gh pr merge` when the target PR lacks the receipt while failing open with a warning on PR-body fetch errors. (XOS-138)

## 0.4.1 - 2026-06-28

- Fix Stage 5.5 screenshot-attach mechanism: commit PNGs to the tracked `docs/verify/<ticket>/` path so they render in the PR "Files changed" tab (the proven-reliable method for a PRIVATE repo). Replaces the prior `github.com/user-attachments` 200-gate, which the bus proved is not reliably scriptable by a cell (raw/release URLs 404 for a private-repo viewer; inline user-attachments needs web-UI drag-drop). (XOS-118 follow-up)

## 0.4.0 - 2026-06-28

- Add Stage 5.5 E2E + VISUAL verification, Stage 5.6 real `/simplify`, and Stage 5.7 targeted verification rerun to `/ship-feature`. (XOS-118)
- Document the light XOS-112 reload-on-upgrade preflight coupling for required `/ship-feature` upgrades.

## 0.3.0 - 2026-06-23

- Removed the fable-5 reasoning gate (claude-fable-5 unavailable; reintroduced by mistake in 0.2.0). Reasoning validation now via cross-family judge-panel. (XOS-59 / XOS-56 follow-up)

## 0.2.0 - 2026-06-10

- Self-contained: bundled sdlc-work-claim, sdlc-worktree-isolation, ship-feature-gate rules + fable5-reasoning-validate script into the plugin; skill now invokes them via `${CLAUDE_PLUGIN_ROOT}` (portable on any machine, no `~/cyborg` dependency).

## 0.1.0 - 2026-06-10

- Package the canonical `ship-feature` Agentic SDLC skill as the cross-xOS `super-developer` plugin.
- Add the `/ship-feature` command alias.
- Declare global workspace binding so `/ship-feature` resolves from every cwd/repo.
