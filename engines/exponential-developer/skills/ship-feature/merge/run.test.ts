import { expect, test } from "bun:test";
import {
  evaluate,
  fetchSnapshotWith,
  flagValues,
  mergeArgs,
  mergeWhenGreen,
  numberFlag,
  type PrSnapshot,
} from "./run";

// XOS-534. Stage 8 prescribed `gh pr merge --auto --squash` as "auto-merge on CI green". On a
// repository with no branch protection requiring checks — this project's stated norm — `--auto`
// has nothing to wait for and merges immediately. Measured on brand-amplification-engine PR #23:
// `test: pending`, then `--auto`, then `state: MERGED` with `test: COMPLETED/FAILURE`, and main
// stayed red until a fix-forward. The flag was being treated as if it were the wait.

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

function snap(checks: PrSnapshot["checks"], extra: Partial<PrSnapshot> = {}): PrSnapshot {
  return { headSha: SHA, state: "OPEN", mergeable: "MERGEABLE", checks, ...extra };
}
const run = (name: string, status: string, conclusion = "") => ({ __typename: "CheckRun", name, status, conclusion });
const ctx = (context: string, state: string) => ({ __typename: "StatusContext", context, state });

const opts = { emptyGraceMs: 30_000, timeoutMs: 600_000, settleMs: 20_000 };

test("XOS-534 the incident: a PENDING check means WAIT, never merge", () => {
  // This is the exact state PR #23 was in when `--auto` merged it.
  expect(evaluate(snap([run("test", "IN_PROGRESS")]), SHA, 1_000, opts).kind).toBe("wait");
});

test("XOS-534 the incident, concluded: the same check FAILING blocks the merge", () => {
  const v = evaluate(snap([run("test", "COMPLETED", "FAILURE")]), SHA, 5_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("test");
});

test("an EMPTY rollup is not green — wait through the grace period, then refuse", () => {
  // Checks take a few seconds to register after a push, so empty-at-first is normal. Empty
  // forever is the trap itself: "nothing pending" read as "nothing failed".
  expect(evaluate(snap([]), SHA, 5_000, opts).kind).toBe("wait");
  const v = evaluate(snap([]), SHA, 31_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("no checks");
});

test("every check SKIPPED is not green — nothing actually ran", () => {
  // A probe that reports the same result for every input is broken, not clean.
  const v = evaluate(snap([run("test", "COMPLETED", "SKIPPED"), run("lint", "COMPLETED", "SKIPPED")]), SHA, 5_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("skipped");
});

test("SKIPPED alongside a real SUCCESS is fine (path-filtered jobs are normal)", () => {
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS"), run("docs", "COMPLETED", "SKIPPED")]), SHA, 5_000, opts).kind).toBe("merge");
});

test("a commit status context counts the same way as a check run", () => {
  expect(evaluate(snap([ctx("sonar", "PENDING")]), SHA, 5_000, opts).kind).toBe("wait");
  expect(evaluate(snap([ctx("sonar", "SUCCESS"), run("test", "COMPLETED", "SUCCESS")]), SHA, 5_000, opts).kind).toBe("merge");
  expect(evaluate(snap([ctx("sonar", "ERROR")]), SHA, 5_000, opts).kind).toBe("fail");
});

test("every non-success conclusion blocks, not just FAILURE", () => {
  for (const conclusion of ["CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]) {
    expect(evaluate(snap([run("test", "COMPLETED", conclusion)]), SHA, 5_000, opts).kind).toBe("fail");
  }
});

test("the head moving during the wait aborts — those checks were for a different commit", () => {
  const v = evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { headSha: OTHER }), SHA, 5_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("head");
});

test("a pending check past the timeout fails loudly instead of waiting forever", () => {
  expect(evaluate(snap([run("test", "IN_PROGRESS")]), SHA, 600_001, opts).kind).toBe("fail");
});

test("merge conflicts block; GitHub still computing mergeability waits", () => {
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { mergeable: "CONFLICTING" }), SHA, 5_000, opts).kind).toBe("fail");
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { mergeable: "UNKNOWN" }), SHA, 5_000, opts).kind).toBe("wait");
});

test("the merge pins the exact commit whose checks passed, and never uses --auto", () => {
  const args = mergeArgs("23", "Exponential-OS/xos", SHA);
  expect(args).toContain("--squash");
  expect(args).not.toContain("--auto");
  // --match-head-commit makes GitHub refuse if a commit lands between the check and the merge.
  const i = args.indexOf("--match-head-commit");
  expect(i).toBeGreaterThan(-1);
  expect(args[i + 1]).toBe(SHA);
});

// --- the loop, with injected I/O ---

function scripted(snapshots: PrSnapshot[]) {
  let i = 0;
  let clock = 0;
  const merged: string[] = [];
  return {
    merged,
    deps: {
      fetch: () => snapshots[Math.min(i++, snapshots.length - 1)],
      merge: (sha: string) => {
        merged.push(sha);
        snapshots.push(snap([], { state: "MERGED" }));
        i = snapshots.length - 1;
        return { ok: true, output: "" };
      },
      sleep: async (ms: number) => {
        clock += ms;
      },
      now: () => clock,
    },
  };
}

test("loop: pending -> success merges exactly once, at the observed head", async () => {
  const s = scripted([snap([run("test", "IN_PROGRESS")]), snap([run("test", "COMPLETED", "SUCCESS")])]);
  const result = await mergeWhenGreen({ pr: "23", repo: "o/r", pollMs: 10_000, ...opts, ...s.deps });
  expect(result.ok).toBe(true);
  expect(s.merged).toEqual([SHA]);
});

test("loop: the XOS-534 sequence never reaches the merge", async () => {
  const s = scripted([snap([run("test", "IN_PROGRESS")]), snap([run("test", "COMPLETED", "FAILURE")])]);
  const result = await mergeWhenGreen({ pr: "23", repo: "o/r", pollMs: 10_000, ...opts, ...s.deps });
  expect(result.ok).toBe(false);
  expect(s.merged).toEqual([]);
});

test("loop: the PR #63 replay — a check that registers AFTER the rest went green blocks the merge", async () => {
  // Measured, not hypothetical. On xos PR #63: `test` completed SUCCESS at 23:14:32Z; at the
  // moment the rollup was read it listed ONLY `test`; SonarCloud completed FAILURE at 23:14:51Z
  // (3.7% duplication on new code); the PR was merged at 23:14:57Z — six seconds later. A
  // rollup that is "all green" can still be missing a check that has not surfaced yet, so green
  // must hold for a settle window before it counts.
  const s = scripted([
    snap([run("test", "COMPLETED", "SUCCESS")]),
    snap([run("test", "COMPLETED", "SUCCESS"), run("SonarCloud Code Analysis", "COMPLETED", "FAILURE")]),
  ]);
  const result = await mergeWhenGreen({ pr: "63", repo: "o/r", pollMs: 10_000, ...opts, ...s.deps });
  expect(result.ok).toBe(false);
  expect(s.merged).toEqual([]);
  expect(result.message).toContain("SonarCloud");
});

test("loop: a new PENDING check appearing during the settle window restarts the wait", async () => {
  const s = scripted([
    snap([run("test", "COMPLETED", "SUCCESS")]),
    snap([run("test", "COMPLETED", "SUCCESS"), run("sonar", "IN_PROGRESS")]),
    snap([run("test", "COMPLETED", "SUCCESS"), run("sonar", "COMPLETED", "SUCCESS")]),
  ]);
  const result = await mergeWhenGreen({ pr: "1", repo: "o/r", pollMs: 10_000, ...opts, ...s.deps });
  expect(result.ok).toBe(true);
  expect(s.merged).toEqual([SHA]);
});

test("an explicitly ADVISORY check does not block, and nothing is advisory by default", () => {
  const sonarRed = snap([run("test", "COMPLETED", "SUCCESS"), run("SonarCloud Code Analysis", "COMPLETED", "FAILURE")]);
  expect(evaluate(sonarRed, SHA, 5_000, opts).kind).toBe("fail");
  expect(evaluate(sonarRed, SHA, 5_000, { ...opts, advisory: ["SonarCloud Code Analysis"] }).kind).toBe("merge");
  // Advisory is per check, not a blanket: a REQUIRED failure still blocks. The passing `lint` is
  // load-bearing — without a real pass, a blanket advisory turns everything into "skipped" and the
  // all-skipped rule produces this FAIL instead, so a blanket-advisory bug passed this test.
  const testRed = snap([
    run("test", "COMPLETED", "FAILURE"),
    run("SonarCloud Code Analysis", "COMPLETED", "FAILURE"),
    run("lint", "COMPLETED", "SUCCESS"),
  ]);
  expect(evaluate(testRed, SHA, 5_000, { ...opts, advisory: ["SonarCloud Code Analysis"] }).kind).toBe("fail");
});

test("loop: checks surfacing in WAVES restart the settle clock", async () => {
  // Real pattern from PR #63: workflow jobs surface first, a third-party app later. A newly
  // surfaced green check signals more may be coming, so the settle window restarts. Without
  // that, settle measured from the FIRST green merges at t=20s — before Sonar's failure lands.
  const s = scripted([
    snap([run("test", "COMPLETED", "SUCCESS")]), //                                   t=0
    snap([run("test", "COMPLETED", "SUCCESS"), run("lint", "COMPLETED", "SUCCESS")]), //  t=10s  new wave
    snap([run("test", "COMPLETED", "SUCCESS"), run("lint", "COMPLETED", "SUCCESS")]), //  t=20s
    snap([run("test", "COMPLETED", "SUCCESS"), run("lint", "COMPLETED", "SUCCESS"), run("sonar", "COMPLETED", "FAILURE")]), // t=30s
  ]);
  const result = await mergeWhenGreen({ pr: "1", repo: "o/r", pollMs: 10_000, ...opts, ...s.deps });
  expect(result.ok).toBe(false);
  expect(s.merged).toEqual([]);
});

test("loop: a merge command that succeeds but leaves the PR open is a failure", async () => {
  // Verify the outcome, not the command's exit status.
  let clock = 0;
  const result = await mergeWhenGreen({
    pr: "23",
    repo: "o/r",
    pollMs: 10_000,
    ...opts,
    fetch: () => snap([run("test", "COMPLETED", "SUCCESS")]),
    merge: () => ({ ok: true, output: "" }),
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  });
  expect(result.ok).toBe(false);
  expect(result.message).toContain("not merged");
});

// --- Cross-family review round (Gemini; the OpenAI lane was out of credits) ---

test("review: an empty head SHA fails instead of silently dropping the commit pin", () => {
  // `--match-head-commit ""` would make gh omit the guard entirely.
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { headSha: "" }), "", 5_000, opts).kind).toBe("fail");
  expect(() => mergeArgs("1", "o/r", "")).toThrow();
});

test("review: a conflicted PR is reported as a CONFLICT, not as missing CI", () => {
  // GitHub skips pull_request workflows on a conflicted PR, so its rollup is empty.
  const v = evaluate(snap([], { mergeable: "CONFLICTING" }), SHA, 120_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") {
    expect(v.what).toContain("conflict");
    expect(v.what).not.toContain("no checks");
  }
});

test("review: green checks do not override a CHANGES_REQUESTED review", () => {
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { reviewDecision: "CHANGES_REQUESTED" }), SHA, 5_000, opts).kind).toBe("fail");
});

test("review: a re-run is judged by its LATEST attempt, not blocked forever by the old one", () => {
  const old = (c: string) => ({ ...run("test", "COMPLETED", c), startedAt: "2026-12-14T10:00:00Z" });
  const fresh = (c: string) => ({ ...run("test", "COMPLETED", c), startedAt: "2026-12-14T11:00:00Z" });
  expect(evaluate(snap([old("FAILURE"), fresh("SUCCESS")]), SHA, 5_000, opts).kind).toBe("merge");
  expect(evaluate(snap([old("SUCCESS"), fresh("FAILURE")]), SHA, 5_000, opts).kind).toBe("fail");
  // Without timestamps a duplicate can only ever block.
  expect(evaluate(snap([run("test", "COMPLETED", "FAILURE"), run("test", "COMPLETED", "SUCCESS")]), SHA, 5_000, opts).kind).toBe("fail");
});

test("review: an ADVISORY check passing cannot stand in for the required ones", () => {
  // Required checks all skipped; only the advisory check ran. That proves nothing about the code.
  const v = evaluate(
    snap([run("test", "COMPLETED", "SKIPPED"), run("SonarCloud Code Analysis", "COMPLETED", "SUCCESS")]),
    SHA,
    5_000,
    { ...opts, advisory: ["SonarCloud Code Analysis"] }
  );
  expect(v.kind).toBe("fail");
});

test("review: a check set that never stops changing times out instead of hanging", async () => {
  // Each poll surfaces a NEW green check, which restarts the settle clock. Before the fix there was
  // no overall budget while green, so this never returned. The call cap turns a hang into a thrown
  // failure, so a regression fails the test rather than stalling the suite.
  let clock = 0;
  let calls = 0;
  const result = await mergeWhenGreen({
    pr: "1",
    repo: "o/r",
    pollMs: 10_000,
    ...opts,
    fetch: () => {
      if (++calls > 500) throw new Error("hang: overall timeout was never enforced");
      return snap([run("test", "COMPLETED", "SUCCESS"), run(`wave-${calls}`, "COMPLETED", "SUCCESS")]);
    },
    merge: () => ({ ok: true, output: "" }),
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  });
  expect(result.ok).toBe(false);
  expect(result.message).toContain("timed out");
  expect(calls).toBeLessThan(500);
});

test("review: non-numeric or non-positive timing fails fast instead of disabling the timeout", async () => {
  const result = await mergeWhenGreen({
    pr: "1",
    repo: "o/r",
    pollMs: 10_000,
    ...opts,
    timeoutMs: Number("abc"),
    fetch: () => {
      throw new Error("must not even read");
    },
    merge: () => ({ ok: true, output: "" }),
    sleep: async () => {},
    now: () => 0,
  });
  expect(result.ok).toBe(false);
  expect(result.message).toContain("timeoutMs");
  expect(() => numberFlag(["--timeout-ms", "abc"], "--timeout-ms", 1)).toThrow();
  expect(() => numberFlag(["--poll-ms", "0"], "--poll-ms", 1)).toThrow();
  expect(numberFlag([], "--poll-ms", 15_000)).toBe(15_000);
});

test("review: a flag never swallows the next flag as its value", () => {
  expect(() => flagValues(["--advisory", "--settle-ms", "1000"], "--advisory")).toThrow();
  expect(flagValues(["--advisory", "SonarCloud Code Analysis", "--advisory", "lint"], "--advisory")).toEqual([
    "SonarCloud Code Analysis",
    "lint",
  ]);
});

test("review: a warning on stderr does not corrupt the JSON read", () => {
  const s = fetchSnapshotWith(
    () => ({
      ok: true,
      stdout: JSON.stringify({ headRefOid: SHA, state: "OPEN", mergeable: "MERGEABLE", reviewDecision: "", statusCheckRollup: [] }),
      stderr: "A new release of gh is available: 2.99.0\n",
    }),
    "1",
    "o/r"
  );
  expect(s.headSha).toBe(SHA);
  expect(s.state).toBe("OPEN");
});

function loopDeps(fetchSeq: () => PrSnapshot, merge: () => { ok: boolean; output: string }) {
  let clock = 0;
  return {
    pr: "1",
    repo: "o/r",
    pollMs: 10_000,
    ...opts,
    fetch: fetchSeq,
    merge,
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

test("review: a lagging read after the merge is retried, not reported as a failure", async () => {
  let merged = false;
  let lag = 0;
  const result = await mergeWhenGreen(
    loopDeps(
      () => {
        if (!merged) return snap([run("test", "COMPLETED", "SUCCESS")]);
        // GitHub's read side still says OPEN once after the merge landed.
        return lag++ === 0 ? snap([run("test", "COMPLETED", "SUCCESS")]) : snap([], { state: "MERGED" });
      },
      () => {
        merged = true;
        return { ok: true, output: "" };
      }
    )
  );
  expect(result.ok).toBe(true);
});

test("review: a merge command that timed out but DID merge is reported as merged, with a note", async () => {
  let merged = false;
  const result = await mergeWhenGreen(
    loopDeps(
      () => (merged ? snap([], { state: "MERGED" }) : snap([run("test", "COMPLETED", "SUCCESS")])),
      () => {
        merged = true;
        return { ok: false, output: "context deadline exceeded" };
      }
    )
  );
  expect(result.ok).toBe(true);
  expect(result.message).toContain("NOTE");
});

test("review: one transient read error is retried rather than failing the merge", async () => {
  let calls = 0;
  let merged = false;
  const result = await mergeWhenGreen(
    loopDeps(
      () => {
        calls++;
        if (calls === 2) throw new Error("HTTP 502");
        return merged ? snap([], { state: "MERGED" }) : snap([run("test", "COMPLETED", "SUCCESS")]);
      },
      () => {
        merged = true;
        return { ok: true, output: "" };
      }
    )
  );
  expect(result.ok).toBe(true);
});

test("review: a waived advisory failure is DISCLOSED in the success message", async () => {
  let merged = false;
  const deps = loopDeps(
    () =>
      merged
        ? snap([], { state: "MERGED" })
        : snap([run("test", "COMPLETED", "SUCCESS"), run("SonarCloud Code Analysis", "COMPLETED", "FAILURE")]),
    () => {
      merged = true;
      return { ok: true, output: "" };
    }
  );
  const result = await mergeWhenGreen({ ...deps, advisory: ["SonarCloud Code Analysis", "Sonarcloud typo"] });
  expect(result.ok).toBe(true);
  expect(result.message).toContain("WAIVED");
  expect(result.message).toContain("SonarCloud Code Analysis");
  expect(result.message).toContain("Sonarcloud typo");
});

// --- confirming review (Gemini, second pass) ---

test("review 2: the PR merged at a DIFFERENT head is not our merge and is not reported OK", async () => {
  // --match-head-commit refused our merge; someone else merged another commit meanwhile.
  let tried = false;
  const result = await mergeWhenGreen(
    loopDeps(
      () => (tried ? snap([], { state: "MERGED", headSha: OTHER }) : snap([run("test", "COMPLETED", "SUCCESS")])),
      () => {
        tried = true;
        return { ok: false, output: "head branch was modified" };
      }
    )
  );
  expect(result.ok).toBe(false);
  expect(result.message).toContain("not " + SHA.slice(0, 9));
});

test("review 2: a re-run is chosen by comparing like with like, never a start time against a finish time", () => {
  // Old attempt: started 10:00, finished 10:30 (FAILURE). New attempt: started 10:20, still running.
  // Comparing new.startedAt (10:20) with old.completedAt (10:30) would wrongly keep the old one.
  const old = { ...run("test", "COMPLETED", "FAILURE"), startedAt: "2026-12-14T10:00:00Z", completedAt: "2026-12-14T10:30:00Z" };
  const fresh = { ...run("test", "COMPLETED", "SUCCESS"), startedAt: "2026-12-14T10:20:00Z", completedAt: "2026-12-14T10:40:00Z" };
  expect(evaluate(snap([old, fresh]), SHA, 5_000, opts).kind).toBe("merge");
  expect(evaluate(snap([fresh, old]), SHA, 5_000, opts).kind).toBe("merge");
});

test("review 2: a TIE between duplicates keeps the failure, whichever order they arrive in", () => {
  const at = { startedAt: "2026-12-14T10:00:00Z" };
  const pass = { ...run("test", "COMPLETED", "SUCCESS"), ...at };
  const fail = { ...run("test", "COMPLETED", "FAILURE"), ...at };
  expect(evaluate(snap([fail, pass]), SHA, 5_000, opts).kind).toBe("fail");
  expect(evaluate(snap([pass, fail]), SHA, 5_000, opts).kind).toBe("fail");
});

test("review 2: status contexts are ordered by createdAt, so a newer SUCCESS supersedes an older ERROR", () => {
  const older = { ...ctx("sonar", "ERROR"), createdAt: "2026-12-14T10:00:00Z" };
  const newer = { ...ctx("sonar", "SUCCESS"), createdAt: "2026-12-14T10:05:00Z" };
  const checks = [newer, older, run("test", "COMPLETED", "SUCCESS")];
  expect(evaluate(snap(checks), SHA, 5_000, opts).kind).toBe("merge");
  // and the reverse — newer ERROR — blocks
  const checks2 = [{ ...older, state: "SUCCESS" }, { ...newer, state: "ERROR" }, run("test", "COMPLETED", "SUCCESS")];
  expect(evaluate(snap(checks2), SHA, 5_000, opts).kind).toBe("fail");
});

test("review 2: same job name in two workflows are two checks — one failing is not hidden by the other", () => {
  const a = { ...run("test", "COMPLETED", "SUCCESS"), workflowName: "unit", startedAt: "2026-12-14T10:05:00Z" };
  const b = { ...run("test", "COMPLETED", "FAILURE"), workflowName: "e2e", startedAt: "2026-12-14T10:00:00Z" };
  expect(evaluate(snap([b, a]), SHA, 5_000, opts).kind).toBe("fail");
});

test("review 2: CHANGES_REQUESTED in latestReviews blocks even when reviewDecision is empty (no branch protection)", () => {
  const v = evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { reviewDecision: "", reviews: ["APPROVED", "CHANGES_REQUESTED"] }), SHA, 5_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("requested changes");
  expect(evaluate(snap([run("test", "COMPLETED", "SUCCESS")], { reviews: ["APPROVED", "COMMENTED"] }), SHA, 5_000, opts).kind).toBe("merge");
});

test("review 2: latestReviews is read from gh", () => {
  const s = fetchSnapshotWith(
    () => ({
      ok: true,
      stdout: JSON.stringify({
        headRefOid: SHA,
        state: "OPEN",
        mergeable: "MERGEABLE",
        reviewDecision: "",
        latestReviews: [{ state: "CHANGES_REQUESTED", author: { login: "x" } }],
        statusCheckRollup: [],
      }),
      stderr: "",
    }),
    "1",
    "o/r"
  );
  expect(s.reviews).toEqual(["CHANGES_REQUESTED"]);
});

test("review 2: an empty rollup with mergeability UNKNOWN waits rather than blaming missing CI", () => {
  expect(evaluate(snap([], { mergeable: "UNKNOWN" }), SHA, 31_000, opts).kind).toBe("wait");
  // once GitHub says CONFLICTING, it is reported as the conflict it is
  const v = evaluate(snap([], { mergeable: "CONFLICTING" }), SHA, 40_000, opts);
  expect(v.kind).toBe("fail");
  if (v.kind === "fail") expect(v.what).toContain("conflict");
  // and it cannot wait forever
  expect(evaluate(snap([], { mergeable: "UNKNOWN" }), SHA, 600_001, opts).kind).toBe("fail");
});

test("review 2: an advisory typo is surfaced when the merge is REFUSED, not only after a merge", async () => {
  const deps = loopDeps(
    () => snap([run("test", "COMPLETED", "FAILURE")]),
    () => ({ ok: true, output: "" })
  );
  const result = await mergeWhenGreen({ ...deps, advisory: ["tset"] });
  expect(result.ok).toBe(false);
  expect(result.message).toContain("tset");
});

test("review 2: an empty --advisory name is rejected", async () => {
  expect(() => flagValues(["--advisory", ""], "--advisory")).toThrow();
  expect(() => flagValues(["--advisory", "  "], "--advisory")).toThrow();
  const deps = loopDeps(() => snap([run("test", "COMPLETED", "SUCCESS")]), () => ({ ok: true, output: "" }));
  const result = await mergeWhenGreen({ ...deps, advisory: [""] });
  expect(result.ok).toBe(false);
  expect(result.message).toContain("advisory");
});

test("review 2: a NaN readAttempts still reads (and retries) instead of never reading", async () => {
  let calls = 0;
  let merged = false;
  const deps = loopDeps(
    () => {
      calls++;
      if (calls === 1) throw new Error("HTTP 502");
      return merged ? snap([], { state: "MERGED" }) : snap([run("test", "COMPLETED", "SUCCESS")]);
    },
    () => {
      merged = true;
      return { ok: true, output: "" };
    }
  );
  const result = await mergeWhenGreen({ ...deps, readAttempts: Number.NaN });
  expect(result.ok).toBe(true);
});

test("review 2: entries with no timestamp field in common cannot be ordered, so the failure is kept", () => {
  // A start time against a finish time says nothing about which attempt is later.
  const failing = { ...run("test", "COMPLETED", "FAILURE"), startedAt: "2026-12-14T10:20:00Z" };
  const passing = { ...run("test", "COMPLETED", "SUCCESS"), completedAt: "2026-12-14T10:30:00Z" };
  expect(evaluate(snap([failing, passing]), SHA, 5_000, opts).kind).toBe("fail");
  expect(evaluate(snap([passing, failing]), SHA, 5_000, opts).kind).toBe("fail");
});

test("review 2: green that drops to PENDING and returns (a re-run, same check names) must hold again from scratch", async () => {
  // t=0 green, t=10s re-run pending, t=20s green again. settleMs is 20s: without restarting the
  // clock, the merge would fire at t=20s on a check that concluded that same instant.
  const green = snap([run("test", "COMPLETED", "SUCCESS")]);
  const rerun = snap([run("test", "IN_PROGRESS")]);
  let reads = 0;
  let mergedAt = -1;
  const deps = loopDeps(
    () => {
      reads++;
      if (mergedAt >= 0) return snap([], { state: "MERGED" });
      return reads === 2 ? rerun : green;
    },
    () => {
      mergedAt = deps.now();
      return { ok: true, output: "" };
    }
  );
  const result = await mergeWhenGreen(deps);
  expect(result.ok).toBe(true);
  expect(mergedAt).toBeGreaterThanOrEqual(40_000);
});
