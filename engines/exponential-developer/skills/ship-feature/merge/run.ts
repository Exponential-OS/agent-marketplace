#!/usr/bin/env bun
/**
 * skills/ship-feature/merge/run.ts — Stage 8's merge.
 *
 * Waits until the PR's check rollup is NON-EMPTY, fully CONCLUDED and GREEN on the exact head
 * commit, then merges THAT commit and re-reads the PR to confirm. It never uses `--auto`.
 *
 *   bun run ${CLAUDE_PLUGIN_ROOT}/skills/ship-feature/merge/run.ts <pr> --repo <owner/name>
 *          [--advisory "<check name>"]... [--timeout-ms N] [--settle-ms N]
 *          [--empty-grace-ms N] [--poll-ms N]
 *
 * Exit 0 = merged and re-read as merged. Exit 1 = did not merge (WHAT/HOW on stdout).
 *
 * XOS-534. Stage 8 used to prescribe `gh pr merge --auto --squash` as "auto-merge on CI green".
 * `--auto` only waits for checks that branch protection REQUIRES, and this pipeline runs with no
 * branch protection, so it waited for nothing and merged at once. Measured on
 * brand-amplification-engine PR #23: `test: pending`, `--auto`, `state: MERGED`, then
 * `test: FAILURE` and a red main. A hand-rolled "wait until the rollup is green" was no better:
 * on xos PR #63 the rollup listed only `test: SUCCESS` when read, SonarCloud reported FAILURE 19s
 * later, and the PR merged 6s after that.
 *
 * Every "no failures" that is not actually "green" is refused here:
 *   pending checks            -> wait for them to conclude
 *   an EMPTY rollup           -> nothing ran; wait out registration, then refuse
 *   every check SKIPPED       -> nothing ran either; refuse
 *   green that has not HELD   -> checks surface in waves; wait for the set to settle
 * A probe that reports the same result for every input is broken, not clean.
 *
 * Hardened after a cross-family review (Gemini): an overall timeout that holds even while green
 * keeps resetting, validated numeric flags, a rejected empty head SHA (which would have made
 * `--match-head-commit ""` drop the pin), stdout parsed apart from stderr, re-runs de-duplicated,
 * CHANGES_REQUESTED honoured, transient read errors retried, and the merge outcome re-read with
 * retries — including after a merge command that timed out.
 */

import { spawnSync } from "node:child_process";

export interface PrSnapshot {
  headSha: string;
  state: string;
  mergeable: string;
  reviewDecision?: string;
  /**
   * States of each reviewer's latest review. `reviewDecision` is null on a repository without branch
   * protection, so a blocking review is only visible here.
   */
  reviews?: string[];
  checks: Array<Record<string, unknown>>;
}

export type Verdict =
  | { kind: "wait"; why: string }
  | { kind: "merge" }
  | { kind: "fail"; what: string; how: string };

export interface Timing {
  emptyGraceMs: number;
  timeoutMs: number;
  /**
   * How long green must hold, with an unchanged set of checks, before it counts. A rollup can be
   * all-green while still missing a check that has not surfaced yet (xos PR #63).
   */
  settleMs: number;
  /**
   * Checks whose FAILURE does not block. EMPTY by default: every check is required unless the
   * caller names it, so an exception is visible at the call site. An advisory check never counts
   * as the "at least one real check ran" pass, and any waiver is disclosed in the result.
   */
  advisory?: string[];
}

type Outcome = "pending" | "pass" | "skip" | "fail";

const SHA_RE = /^[0-9a-f]{40}$/i;

function upper(value: unknown): string {
  return typeof value === "string" ? value.toUpperCase() : "";
}

export function checkName(check: Record<string, unknown>): string {
  const name = check["name"] ?? check["context"];
  return typeof name === "string" && name ? name : "(unnamed check)";
}

function isStatusContext(check: Record<string, unknown>): boolean {
  return upper(check["__typename"]) === "STATUSCONTEXT" || (check["state"] !== undefined && check["status"] === undefined);
}

/**
 * One rollup entry as pending / pass / skip / fail. Anything not positively known to have passed
 * or been skipped is a failure — an unrecognised conclusion must never read as green.
 */
function outcome(check: Record<string, unknown>): Outcome {
  if (isStatusContext(check)) {
    const state = upper(check["state"]);
    if (state === "SUCCESS") return "pass";
    if (state === "PENDING" || state === "EXPECTED") return "pending";
    return "fail";
  }
  if (upper(check["status"]) !== "COMPLETED") return "pending";
  const conclusion = upper(check["conclusion"]);
  if (conclusion === "SUCCESS") return "pass";
  if (conclusion === "SKIPPED" || conclusion === "NEUTRAL") return "skip";
  return "fail";
}

const RANK: Record<Outcome, number> = { pass: 0, skip: 1, pending: 2, fail: 3 };

function time(check: Record<string, unknown>, field: string): number | null {
  const v = check[field];
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Which of two same-named entries is the later attempt: >0 `a`, <0 `b`, 0 unknown. Only ever
 * compares a field against the SAME field — a start time against a finish time says nothing.
 * Check runs carry startedAt; status contexts carry only createdAt.
 */
function recency(a: Record<string, unknown>, b: Record<string, unknown>): number {
  for (const field of ["startedAt", "createdAt", "completedAt"]) {
    const ta = time(a, field);
    const tb = time(b, field);
    if (ta !== null && tb !== null && ta !== tb) return ta - tb;
  }
  return 0;
}

/**
 * Re-runs leave several entries with one name. Keep the later attempt; when that cannot be told —
 * no comparable timestamps, or a tie — keep the WORSE outcome, so an ambiguous duplicate can only
 * ever block, never pass. Keyed by kind and workflow as well as name, so a status context and a
 * check run that share a name, or two workflows with a `test` job each, stay separate.
 */
export function latestChecks(checks: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const check of checks) {
    const workflow = typeof check["workflowName"] === "string" ? check["workflowName"] : "";
    const key = `${isStatusContext(check) ? "ctx" : "run"}\u0000${workflow}\u0000${checkName(check)}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, check);
      continue;
    }
    const r = recency(check, prev);
    if (r > 0 || (r === 0 && RANK[outcome(check)] > RANK[outcome(prev)])) byKey.set(key, check);
  }
  return [...byKey.values()];
}

interface Item {
  name: string;
  outcome: Outcome;
  advisory: boolean;
}

function classify(s: PrSnapshot, t: Timing): Item[] {
  const advisory = new Set(t.advisory ?? []);
  return latestChecks(s.checks).map((c) => {
    const name = checkName(c);
    const isAdvisory = advisory.has(name);
    const o = outcome(c);
    return { name, advisory: isAdvisory, outcome: o === "fail" && isAdvisory ? "skip" : o };
  });
}

function namesWith(items: Item[], which: Outcome): string {
  return items.filter((i) => i.outcome === which).map((i) => i.name).join(", ");
}

function changesRequested(s: PrSnapshot): boolean {
  const states = [s.reviewDecision, ...(s.reviews ?? [])];
  return states.some((r) => upper(r) === "CHANGES_REQUESTED");
}

/** Anything about the PR itself — not its checks — that rules a merge out. */
function prBlocker(s: PrSnapshot, startSha: string): Verdict | null {
  if (s.state !== "OPEN") {
    return {
      kind: "fail",
      what: `PR is ${s.state || "in an unknown state"}, not OPEN.`,
      how: "If someone else merged or closed it, there is nothing to merge; check the PR before retrying.",
    };
  }
  if (!SHA_RE.test(s.headSha) || !SHA_RE.test(startSha)) {
    // An empty head SHA would make `--match-head-commit ""` silently drop the commit pin.
    return {
      kind: "fail",
      what: `could not read a valid head commit for the PR (got "${s.headSha}").`,
      how: "Re-run once `gh pr view <pr> --json headRefOid` returns a 40-character SHA.",
    };
  }
  if (s.headSha !== startSha) {
    return {
      kind: "fail",
      what: `the PR head moved from ${startSha.slice(0, 9)} to ${s.headSha.slice(0, 9)} during the wait, so the checks observed so far belong to a different commit.`,
      how: "Re-run this command; it will wait for the new head's checks from the start.",
    };
  }
  if (changesRequested(s)) {
    return {
      kind: "fail",
      what: "a reviewer has requested changes.",
      how: "Address the review and get it re-approved or dismissed. Green checks do not override a blocking review.",
    };
  }
  // Before the rollup checks: GitHub skips pull_request workflows on a conflicted PR, so its rollup
  // is empty — and an empty-rollup verdict would blame missing CI for what is a merge conflict.
  if (s.mergeable === "CONFLICTING") {
    return { kind: "fail", what: "the PR has merge conflicts with its base.", how: "Rebase on main, push, and re-run." };
  }
  return null;
}

/** An empty rollup: nothing ran (yet). Never green. */
function emptyRollup(s: PrSnapshot, startSha: string, elapsedMs: number, t: Timing): Verdict {
  if (elapsedMs < t.emptyGraceMs) return { kind: "wait", why: "no checks registered yet" };
  // Mergeability is computed lazily. Until GitHub knows, an empty rollup may yet turn out to be a
  // conflict (which skips CI) rather than missing CI — so do not blame CI before it says.
  if (s.mergeable !== "MERGEABLE" && elapsedMs < t.timeoutMs) {
    return { kind: "wait", why: "no checks, and GitHub has not finished computing mergeability" };
  }
  return {
    kind: "fail",
    what: `no checks reported for ${startSha.slice(0, 9)} after ${Math.round(elapsedMs / 1000)}s.`,
    how:
      'This repository requires no checks, so "nothing pending" is not "green" (XOS-534). Confirm CI runs on pull requests here. ' +
      "If the repository genuinely has no CI, run its suite locally and merge by hand — do not let an empty rollup count as a pass.",
  };
}

/** A non-empty rollup: red, pending, nothing-real-ran, or green. */
function rollupVerdict(items: Item[], s: PrSnapshot, startSha: string, elapsedMs: number, t: Timing): Verdict {
  const failed = namesWith(items, "fail");
  if (failed) {
    return {
      kind: "fail",
      what: `check(s) did not pass on ${startSha.slice(0, 9)}: ${failed}.`,
      how: "Fix the failure and push. Do not merge red — main is pulled by every other session.",
    };
  }

  const pending = namesWith(items, "pending");
  if (pending) {
    if (elapsedMs >= t.timeoutMs) {
      return {
        kind: "fail",
        what: `timed out after ${Math.round(elapsedMs / 1000)}s still waiting on: ${pending}.`,
        how: "Inspect the run (`gh pr checks`). Re-run this command once it concludes; never merge with a check outstanding.",
      };
    }
    return { kind: "wait", why: `waiting on: ${pending}` };
  }

  if (!items.some((i) => i.outcome === "pass" && !i.advisory)) {
    return {
      kind: "fail",
      what: `no required check actually passed on ${startSha.slice(0, 9)} — everything was skipped, neutral, or advisory.`,
      how: "A rollup in which nothing required executed proves nothing. Find out why the jobs did not run before merging.",
    };
  }

  if (s.mergeable !== "MERGEABLE") {
    if (elapsedMs >= t.timeoutMs) {
      return {
        kind: "fail",
        what: `GitHub never reported the PR as mergeable (last: ${s.mergeable || "unknown"}).`,
        how: "Check the PR page for what is blocking it, then re-run.",
      };
    }
    return { kind: "wait", why: "GitHub is still computing mergeability" };
  }

  return { kind: "merge" };
}

/** The whole decision, as a pure function of one snapshot. */
export function evaluate(s: PrSnapshot, startSha: string, elapsedMs: number, t: Timing): Verdict {
  const blocker = prBlocker(s, startSha);
  if (blocker) return blocker;
  const items = classify(s, t);
  return items.length === 0 ? emptyRollup(s, startSha, elapsedMs, t) : rollupVerdict(items, s, startSha, elapsedMs, t);
}

/** Advisory checks whose failure was waived in this snapshot — always disclosed. */
export function waivedChecks(s: PrSnapshot, advisory: string[] = []): string[] {
  const set = new Set(advisory);
  return latestChecks(s.checks)
    .filter((c) => set.has(checkName(c)) && outcome(c) === "fail")
    .map(checkName);
}

/** Advisory names that matched no check at all — almost always a typo. */
export function unmatchedAdvisory(s: PrSnapshot, advisory: string[] = []): string[] {
  const present = new Set(s.checks.map(checkName));
  return advisory.filter((name) => !present.has(name));
}

/** The merge command. Pinned to the exact commit whose checks passed; never `--auto`. */
export function mergeArgs(pr: string, repo: string, sha: string): string[] {
  if (!SHA_RE.test(sha)) throw new Error(`refusing to build a merge command without a valid head SHA (got "${sha}")`);
  // --match-head-commit: GitHub refuses the merge if a commit lands between our last check and the
  // merge itself, so only the commit we actually watched go green can be merged.
  return ["pr", "merge", pr, "--repo", repo, "--squash", "--match-head-commit", sha];
}

export interface MergeDeps extends Timing {
  pr: string;
  repo: string;
  pollMs: number;
  /** Attempts for each PR read before a transient error is treated as real. */
  readAttempts?: number;
  fetch: () => PrSnapshot;
  merge: (sha: string) => { ok: boolean; output: string };
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

async function readWithRetry(d: MergeDeps): Promise<PrSnapshot> {
  const n = d.readAttempts;
  const attempts = typeof n === "number" && Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 3;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return d.fetch();
    } catch (err) {
      last = err;
      if (i < attempts - 1) await d.sleep(Math.min(d.pollMs, 5_000));
    }
  }
  throw last;
}

/** After a merge attempt, GitHub's read side can lag. Re-read a few times before deciding. */
async function confirmMerged(d: MergeDeps): Promise<PrSnapshot | null> {
  const attempts = 5;
  let last: PrSnapshot | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      last = d.fetch();
      if (last.state === "MERGED") return last;
    } catch {
      /* fall through and retry */
    }
    if (i < attempts - 1) await d.sleep(2_000);
  }
  return last;
}

/** Appended to every failure: an advisory name that matched nothing is the likeliest cause of a surprise. */
function advisoryNote(s: PrSnapshot | null, advisory: string[] = []): string {
  if (!s) return "";
  const unmatched = unmatchedAdvisory(s, advisory);
  return unmatched.length ? `\nNOTE: --advisory matched no check (typo?): ${unmatched.join(", ")}` : "";
}

type MergeResult = { ok: boolean; message: string };

function refused(what: string, how: string, note = ""): MergeResult {
  return { ok: false, message: `WHAT: ${what}\nHOW: ${how}${note}` };
}

/**
 * Green has to HOLD: the same set of checks, still green, for settleMs. A new check surfacing, or
 * the verdict leaving green, restarts the clock.
 */
function settleClock(settleMs: number, now: () => number) {
  let since: number | null = null;
  let seen = "";
  return (verdict: Verdict, s: PrSnapshot): boolean => {
    if (verdict.kind !== "merge") {
      since = null;
      return false;
    }
    const set = latestChecks(s.checks)
      .map(checkName)
      .sort((a, b) => (a < b ? -1 : Number(a > b))) // code-unit order: stable across locales
      .join("\u0000");
    if (since === null || set !== seen) {
      since = now();
      seen = set;
    }
    return now() - since >= settleMs;
  };
}

/** Polls until the rollup is green and has held. Returns the settled snapshot, or why it gave up. */
async function waitForSettledGreen(d: MergeDeps, first: PrSnapshot): Promise<PrSnapshot | MergeResult> {
  const startSha = first.headSha;
  const start = d.now();
  const settled = settleClock(d.settleMs, () => d.now());
  let snapshot = first;
  for (;;) {
    const elapsed = d.now() - start;
    const verdict = evaluate(snapshot, startSha, elapsed, d);
    if (verdict.kind === "fail") return refused(verdict.what, verdict.how, advisoryNote(snapshot, d.advisory));
    if (settled(verdict, snapshot)) return snapshot;
    // The overall budget holds no matter what the verdict is. Without this, checks that keep
    // surfacing would reset the settle clock forever and the command would never return.
    if (elapsed >= d.timeoutMs) {
      const why = verdict.kind === "wait" ? verdict.why : "the set of checks never stopped changing";
      return refused(
        `timed out after ${Math.round(elapsed / 1000)}s without a settled green rollup (${why}).`,
        "inspect the PR's checks, then re-run.",
        advisoryNote(snapshot, d.advisory)
      );
    }
    await d.sleep(d.pollMs);
    try {
      snapshot = await readWithRetry(d);
    } catch (err) {
      return refused(`lost the PR while waiting: ${String(err)}`, `re-run once \`gh pr view ${d.pr}\` works.`);
    }
  }
}

/** Judges the merge by its OUTCOME, re-read from GitHub — never by the command's exit status. */
function mergeOutcome(d: MergeDeps, startSha: string, cmd: { ok: boolean; output: string }, after: PrSnapshot | null, notes: string[]): MergeResult {
  const cmdOutput = cmd.output.trim() || "no output";
  if (after?.state === "MERGED" && after.headSha !== startSha) {
    // Someone else merged a different head. Our pinned merge cannot have done it, so the commit
    // whose checks we watched is NOT what landed — never report that as our merge.
    const landed = after.headSha.slice(0, 9) || "an unknown commit";
    return refused(
      `PR ${d.pr} is merged, but at ${landed}, not ${startSha.slice(0, 9)} — the commit whose checks were verified.`,
      "check main's CI for that commit; it was merged without this gate."
    );
  }
  if (after?.state === "MERGED") {
    if (!cmd.ok) notes.push(`the merge command reported failure (${cmdOutput}) but the PR is merged`);
    const note = notes.length ? `\nNOTE: ${notes.join("; ")}` : "";
    return { ok: true, message: `merged PR ${d.pr} at ${startSha} (checks concluded green on that exact commit)${note}` };
  }
  if (!cmd.ok) return refused(`the merge command failed: ${cmdOutput}`, "read the error; if the head moved, re-run.");
  const state = after?.state ?? "unreadable";
  return refused(`the merge command returned success but PR ${d.pr} is not merged (state ${state}).`, "inspect the PR; do not report it merged.");
}

export async function mergeWhenGreen(d: MergeDeps): Promise<MergeResult> {
  const bad = invalidTiming(d);
  if (bad) return refused(bad, "pass positive numbers in milliseconds.");

  let first: PrSnapshot;
  try {
    first = await readWithRetry(d);
  } catch (err) {
    return refused(`could not read PR ${d.pr}: ${String(err)}`, "check `gh auth status` and the repo name.");
  }
  const startSha = first.headSha;
  const settled = await waitForSettledGreen(d, first);
  if (!("headSha" in settled)) return settled;

  const notes: string[] = [];
  const waived = waivedChecks(settled, d.advisory);
  const unmatched = unmatchedAdvisory(settled, d.advisory);
  if (waived.length) notes.push(`WAIVED as advisory (failed, merged anyway): ${waived.join(", ")}`);
  if (unmatched.length) notes.push(`--advisory matched no check (typo?): ${unmatched.join(", ")}`);

  const cmd = d.merge(startSha);
  // A merge command that timed out may still have merged server-side; one that "succeeded" may not have.
  const after = await confirmMerged(d);
  return mergeOutcome(d, startSha, cmd, after, notes);
}

function invalidTiming(d: MergeDeps): string | null {
  for (const [name, value] of [
    ["pollMs", d.pollMs],
    ["timeoutMs", d.timeoutMs],
    ["settleMs", d.settleMs],
    ["emptyGraceMs", d.emptyGraceMs],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) return `${name} must be a positive number of milliseconds (got ${value}).`;
  }
  if ((d.advisory ?? []).some((a) => typeof a !== "string" || a.trim() === "")) return "an --advisory name is empty.";
  if (d.pollMs < 1_000) return `pollMs must be at least 1000 (got ${d.pollMs}); faster polling only burns the GitHub rate limit.`;
  return null;
}

// ---- CLI ----

const GH_TIMEOUT_MS = 30_000;

export interface GhResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}
export type GhRunner = (args: string[]) => GhResult;

let resolvedGh: string | null = null;

/** `gh` as an absolute path, resolved once — never re-looked-up on PATH for each call. */
function ghPath(): string {
  resolvedGh ??= Bun.which("gh");
  if (!resolvedGh) throw new Error("`gh` is not installed or not on PATH");
  return resolvedGh;
}

function gh(args: string[]): GhResult {
  // Bounded: an unbounded subprocess hangs silently. stdout and stderr are kept APART — a warning on
  // stderr from an exit-0 call must not end up inside the JSON we parse.
  let bin: string;
  try {
    bin = ghPath();
  } catch (err) {
    return { ok: false, stdout: "", stderr: String(err) };
  }
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: GH_TIMEOUT_MS });
  const spawnError = r.error ? ` (${r.error.message})` : "";
  const stderr = (r.stderr ?? "") + spawnError;
  return { ok: r.status === 0, stdout: r.stdout ?? "", stderr };
}

export function fetchSnapshotWith(run: GhRunner, pr: string, repo: string): PrSnapshot {
  const r = run(["pr", "view", pr, "--repo", repo, "--json", "headRefOid,state,mergeable,reviewDecision,latestReviews,statusCheckRollup"]);
  if (!r.ok) throw new Error(r.stderr.trim() || "gh pr view failed");
  const j = JSON.parse(r.stdout) as Record<string, unknown>;
  const reviews = Array.isArray(j["latestReviews"]) ? (j["latestReviews"] as Array<Record<string, unknown>>) : [];
  return {
    headSha: typeof j["headRefOid"] === "string" ? j["headRefOid"] : "",
    state: typeof j["state"] === "string" ? j["state"] : "",
    mergeable: typeof j["mergeable"] === "string" ? j["mergeable"] : "",
    reviewDecision: typeof j["reviewDecision"] === "string" ? j["reviewDecision"] : "",
    reviews: reviews.map((rv) => (typeof rv?.["state"] === "string" ? (rv["state"] as string) : "")),
    checks: Array.isArray(j["statusCheckRollup"]) ? (j["statusCheckRollup"] as Array<Record<string, unknown>>) : [],
  };
}

/** A flag's value — never another flag, so `--advisory --settle-ms 1000` cannot swallow a flag. */
export function flagValues(args: string[], name: string): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    if (a !== name) return;
    const v = args[i + 1];
    if (v === undefined || v.startsWith("--") || v.trim() === "") throw new Error(`${name} needs a value`);
    out.push(v);
  });
  return out;
}

export function numberFlag(args: string[], name: string, fallback: number): number {
  const values = flagValues(args, name);
  if (values.length === 0) return fallback;
  const n = Number(values[values.length - 1]);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number (got "${values[values.length - 1]}")`);
  return n;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const pr = args[0];
  let repo: string | undefined;
  let deps: Omit<MergeDeps, "fetch" | "merge" | "sleep" | "now" | "pr" | "repo">;
  try {
    repo = flagValues(args, "--repo")[0];
    if (!pr || pr.startsWith("--") || !repo) throw new Error("missing <pr-number> or --repo");
    deps = {
      pollMs: numberFlag(args, "--poll-ms", 15_000),
      emptyGraceMs: numberFlag(args, "--empty-grace-ms", 60_000),
      timeoutMs: numberFlag(args, "--timeout-ms", 30 * 60_000),
      settleMs: numberFlag(args, "--settle-ms", 60_000),
      advisory: flagValues(args, "--advisory"),
    };
  } catch (err) {
    console.log(
      `WHAT: ${err instanceof Error ? err.message : String(err)}.\nHOW: bun run <plugin>/skills/ship-feature/merge/run.ts <pr-number> --repo <owner/name> [--advisory "<check>"]`
    );
    process.exit(1);
  }
  const result = await mergeWhenGreen({
    pr,
    repo: repo as string,
    ...deps,
    fetch: () => fetchSnapshotWith(gh, pr, repo as string),
    merge: (sha) => {
      const r = gh(mergeArgs(pr, repo as string, sha));
      return { ok: r.ok, output: `${r.stdout}${r.stderr}` };
    },
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  });
  console.log(result.message);
  process.exit(result.ok ? 0 : 1);
}
