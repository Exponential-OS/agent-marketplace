import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { canonicalCommonDir, processInput, sha256Text, type ProcessOptions } from "./handler";

const tempDirs: string[] = [];

interface Fixture {
  root: string;
  specPath: string;
  verdictPath: string;
}

function fixture(specText = "# Feature\n\n## Change manifest\n+ added docs/example.md\n"): Fixture {
  const root = mkdtempSync(join(tmpdir(), "design-review-gate-"));
  tempDirs.push(root);
  const specPath = join(root, "docs", "plans", "feature.md");
  const verdictPath = join(root, "docs", "plans", "feature.design-review.json");
  mkdirSync(dirname(specPath), { recursive: true });
  writeFileSync(specPath, specText);
  return { root, specPath, verdictPath };
}

function options(fx: Fixture): ProcessOptions {
  return {
    specPath: fx.specPath,
    logPath: join(fx.root, "log.jsonl"),
    env: {},
  };
}

function writeVerdict(fx: Fixture, value: Record<string, unknown>): void {
  writeFileSync(
    fx.verdictPath,
    JSON.stringify(
      {
        findings: [],
        spec_sha256: sha256Text(readFileSync(fx.specPath, "utf8")),
        manifest_sha256: sha256Text("manifest"),
        reviewer_model: "claude-fable-5",
        reviewer_family: "anthropic",
        cross_family: "unavailable",
        cycle: 1,
        timestamp: "2026-07-03T12:00:00Z",
        ...value,
      },
      null,
      2
    ) + "\n"
  );
}

function run(fx: Fixture, opts: ProcessOptions = options(fx)) {
  return processInput({ command: "codex exec implement this feature", cwd: fx.root, spec_path: fx.specPath }, opts);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("BLOCK: missing verdict", () => {
  const fx = fixture();
  const result = run(fx);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("no design-review verdict record exists");
  expect(result.message).toContain("WHAT:");
  expect(result.message).toContain("HOW:");
});

test("BLOCK: spec hash tamper", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  writeFileSync(fx.specPath, "# Feature\n\nTampered after review.\n");
  const result = run(fx);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("spec was edited after review");
});

test("BLOCK: RED verdict", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "RED", findings: [{ severity: "RED", lens: "theater", fix: "Build a real behavior change." }] });
  const result = run(fx);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("verdict is RED");
});

test("BLOCK: Class-B applied", () => {
  const fx = fixture();
  writeVerdict(fx, {
    verdict: "YELLOW",
    adjustments: [{ class: "B", applied: true, text: "Remove a required acceptance criterion." }],
  });
  const result = run(fx);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("Class-B design adjustment was applied");
});

test("PASS: GREEN", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const result = run(fx);
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("design review verdict GREEN");
});

test("PASS: YELLOW Class-A", () => {
  const fx = fixture();
  writeVerdict(fx, {
    verdict: "YELLOW",
    findings: [{ severity: "YELLOW", lens: "missing-requirements", fix: "Clarify that existing behavior is unchanged." }],
    adjustments: [{ class: "A", applied: true, text: "Clarify that existing behavior is unchanged." }],
  });
  const result = run(fx);
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("YELLOW");
});

test("PASS: SKIPPED objective rule", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "SKIPPED", rule: "mechanical-manifest" });
  const result = run(fx);
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("skipped");
});

test("PASS: DESIGN_REVIEW_GATE_OFF bypasses the gate", () => {
  const fx = fixture();
  const opts = options(fx);
  opts.env = { DESIGN_REVIEW_GATE_OFF: "1" };
  const result = run(fx, opts);
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("DESIGN_REVIEW_GATE_OFF=1");
});

// --- XOS-491: the marker fallback was unscoped, liveness-blind, and its failure gave a HOW
// that could not work. Every test above passes spec_path explicitly, so they short-circuit at
// the first resolution source and never reach the marker path — which is why none of this was
// covered. These deliberately omit spec_path.
//
// Why the fallback is kept rather than deleted: Stage 4's default is parallel workstreams
// branched `feat/<slug>-<workstream>`, so a branch slug never matches docs/plans/<slug>.md and
// the marker is the ONLY source that resolves the spec on the default build path.

function markerOptions(fx: Fixture, markers: Array<Record<string, unknown>>, now = new Date("2026-12-14T15:00:00Z")): ProcessOptions {
  const activeDir = join(fx.root, "active");
  mkdirSync(activeDir, { recursive: true });
  markers.forEach((m, i) => writeFileSync(join(activeDir, `m${i}.json`), JSON.stringify(m)));
  return {
    activeDir,
    now,
    logPath: join(fx.root, "log.jsonl"),
    env: {},
    // Same repository iff same git common dir. Mocked here; a real-git test below checks the default.
    resolveCommonDir: (p: string) => (p.startsWith(fx.root) ? "common-A" : p.startsWith("/other/repo") ? "common-B" : null),
  };
}

function runNoSpec(fx: Fixture, opts: ProcessOptions) {
  return processInput({ command: "codex exec implement this feature", cwd: fx.root }, opts);
}

const FRESH = "2026-12-14T14:59:00Z";

test("XOS-491 BLOCK: a marker from ANOTHER repository does not resolve this repo's spec", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  // Foreign marker whose slug coincides with this repo's plan. Before the fix it resolved
  // fx.root/docs/plans/feature.md by slug coincidence and the build PASSED on another run's marker.
  const result = runNoSpec(fx, markerOptions(fx, [
    { ticket: "XOS-999", session: "someone-else", branch: "feat/feature", started: FRESH, worktree: "/other/repo" },
  ]));
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("no current docs/plans spec could be resolved");
});

test("XOS-491: this repo's own marker still resolves after 4h when its heartbeat is fresh", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  // started 5h ago (past the 4h TTL), heartbeat 1 min ago. Reading `started` only dropped this
  // marker mid-run — the liveness half #59 fixed in two sibling gates and missed here.
  const result = runNoSpec(fx, markerOptions(fx, [
    { ticket: "XOS-491", session: "me", branch: "feat/feature", started: "2026-12-14T10:00:00Z", heartbeat: FRESH, worktree: fx.root },
  ]));
  expect(result.verdict).toBe("PASS");
});

test("XOS-491: an unresolved spec gets a HOW naming the resolution sources, not 're-run the review'", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const result = runNoSpec(fx, markerOptions(fx, []));
  expect(result.verdict).toBe("BLOCK");
  // The remedy for a bad sidecar is wrong here: the sidecar is already GREEN. An agent obeying
  // "rerun the build once the sidecar is GREEN" loops forever.
  expect(result.message).not.toContain("rerun the build only after the sidecar verdict is GREEN");
  expect(result.message).toContain("spec_path");
  expect(result.message).toContain("docs/plans/");
});

test("XOS-491 regression guard: this repo's own fresh marker still resolves", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const result = runNoSpec(fx, markerOptions(fx, [
    { ticket: "XOS-491", session: "me", branch: "feat/feature", started: FRESH, worktree: fx.root },
  ]));
  expect(result.verdict).toBe("PASS");
});

test("XOS-491 real git: a LINKED worktree of the marker's repo resolves; another repo's marker does not", () => {
  // Every test above mocks resolveCommonDir, and mocks hide exactly the function that decides
  // the outcome. This one uses the default (real `git rev-parse --git-common-dir`) in the shape
  // Stage 4 actually produces: the build runs in a linked worktree under the temp dir, which is
  // NOT inside the marker's worktree directory but IS the same repository.
  const base = mkdtempSync(join(tmpdir(), "drg-realgit-"));
  tempDirs.push(base);
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", cwd, ...args]);
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString()}`);
  };
  const spec = "# Feature\n\n## Change manifest\n+ added docs/example.md\n";

  const r1 = join(base, "r1");
  mkdirSync(join(r1, "docs", "plans"), { recursive: true });
  git(r1, "init", "-q");
  git(r1, "config", "user.email", "t@example.com");
  git(r1, "config", "user.name", "t");
  writeFileSync(join(r1, "docs", "plans", "feature.md"), spec);
  writeFileSync(
    join(r1, "docs", "plans", "feature.design-review.json"),
    JSON.stringify({
      verdict: "GREEN",
      findings: [],
      spec_sha256: sha256Text(spec),
      manifest_sha256: sha256Text("manifest"),
      reviewer_model: "claude-fable-5",
      reviewer_family: "anthropic",
      cross_family: "unavailable",
      cycle: 1,
      timestamp: "2026-07-03T12:00:00Z",
    })
  );
  git(r1, "add", "-A");
  git(r1, "commit", "-qm", "init");
  const workstream = join(base, "r1-ws-a");
  git(r1, "worktree", "add", "-q", workstream, "-b", "feat/feature-ws-a");

  const r2 = join(base, "r2");
  mkdirSync(r2, { recursive: true });
  git(r2, "init", "-q");

  const optsFor = (markerWorktree: string): ProcessOptions => {
    const activeDir = join(base, "active-" + basenameOf(markerWorktree));
    mkdirSync(activeDir, { recursive: true });
    writeFileSync(
      join(activeDir, "m.json"),
      JSON.stringify({ ticket: "XOS-491", session: "s", branch: "feat/feature", started: FRESH, worktree: markerWorktree })
    );
    return { activeDir, now: new Date("2026-12-14T15:00:00Z"), logPath: join(base, "log.jsonl"), env: {} };
  };

  expect(processInput({ command: "codex exec implement", cwd: workstream }, optsFor(r1)).verdict).toBe("PASS");
  expect(processInput({ command: "codex exec implement", cwd: workstream }, optsFor(r2)).verdict).toBe("BLOCK");
});

function basenameOf(p: string): string {
  return p.split("/").filter(Boolean).pop() ?? "x";
}

// --- XOS-491, cross-family review round: four defects the first cut introduced (Codex/OpenAI).

test("XOS-491 review #7: a build is still RECOGNISED when the only fresh marker is foreign (fail closed, not open)", () => {
  // The first cut scoped the classifier too. For marker-dependent build commands that turned a
  // lookup failure into "not a build", which PASSES unreviewed. Recognition must stay broad;
  // only spec RESOLUTION is scoped, so this reaches the unresolved-spec BLOCK instead.
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const result = processInput({ command: "bun run implement", cwd: fx.root }, markerOptions(fx, [
    { ticket: "XOS-999", session: "someone-else", branch: "feat/feature", started: FRESH, worktree: "/other/repo" },
  ]));
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("no current docs/plans spec could be resolved");
});

test("XOS-491 review #10: a marker file containing JSON null is skipped, not fatal", () => {
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const opts = markerOptions(fx, [
    { ticket: "XOS-491", session: "me", branch: "feat/feature", started: FRESH, worktree: fx.root },
  ]);
  writeFileSync(join(opts.activeDir as string, "a-null.json"), "null");
  const result = runNoSpec(fx, opts);
  expect(result.verdict).toBe("PASS");
  // processInput FAILS OPEN on any unexpected exception, so asserting PASS alone was vacuous: a
  // correctly skipped null and a crash-then-allow both return PASS. A mutant removing every null
  // guard survived this test until the next line existed. Assert it was a real decision.
  expect(result.reason).not.toContain("crashed");
});

test("XOS-491 review #10: a lone null marker reaches the unresolved BLOCK, not a fail-open PASS", () => {
  // The case that discriminates. Before the fix, indexing null threw during spec resolution,
  // processInput caught it and returned PASS — so ONE malformed marker file anywhere on the
  // machine silently disabled this gate for every Stage-4 build. Correct handling skips it,
  // finds no spec, and BLOCKs.
  const fx = fixture();
  writeVerdict(fx, { verdict: "GREEN" });
  const opts = markerOptions(fx, []);
  writeFileSync(join(opts.activeDir as string, "a-null.json"), "null");
  const result = runNoSpec(fx, opts);
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("no current docs/plans spec could be resolved");
});

test("XOS-491 review #2/#9: unverifiable common-dir output is NOT an identity", () => {
  // git older than 2.31 echoes the unsupported path-format flag with exit 0, so two unrelated
  // repos both produced this exact text; realpath failed and the old catch returned it as-is,
  // so they compared EQUAL. Anything that is not one absolute, resolvable path is rejected.
  expect(canonicalCommonDir("--path-format=absolute\n.git")).toBeNull();
  expect(canonicalCommonDir(".git")).toBeNull();
  expect(canonicalCommonDir("")).toBeNull();
  expect(canonicalCommonDir("/definitely/does/not/exist/.git")).toBeNull();
  // A RELATIVE path that DOES resolve must still be rejected: realpath evaluates it against the
  // gate's own process cwd, not the build's target, so it would name the wrong repository. The
  // cases above all fail realpath on their own, which is why a mutant dropping the
  // absolute-path check survived until this line existed.
  expect(canonicalCommonDir(".")).toBeNull();
  expect(canonicalCommonDir(tmpdir())).not.toBeNull();
});

test("XOS-491 review #1: an inherited GIT_DIR cannot make two repositories look identical", () => {
  // With GIT_DIR exported, git resolves every path to THAT repository regardless of the
  // directory argument, so all paths shared one common dir and any foreign marker matched.
  const base = mkdtempSync(join(tmpdir(), "drg-gitdir-"));
  tempDirs.push(base);
  const cleanEnv = { ...process.env } as Record<string, string>;
  delete cleanEnv.GIT_DIR;
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", cwd, ...args], { env: cleanEnv });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  };
  const spec = "# Feature\n\n## Change manifest\n+ added docs/example.md\n";
  const a = join(base, "a");
  mkdirSync(join(a, "docs", "plans"), { recursive: true });
  git(a, "init", "-q");
  writeFileSync(join(a, "docs", "plans", "feature.md"), spec);
  writeFileSync(
    join(a, "docs", "plans", "feature.design-review.json"),
    JSON.stringify({
      verdict: "GREEN", findings: [], spec_sha256: sha256Text(spec), manifest_sha256: sha256Text("manifest"),
      reviewer_model: "claude-fable-5", reviewer_family: "anthropic", cross_family: "unavailable", cycle: 1,
      timestamp: "2026-07-03T12:00:00Z",
    })
  );
  const b = join(base, "b");
  mkdirSync(b, { recursive: true });
  git(b, "init", "-q");

  const activeDir = join(base, "active");
  mkdirSync(activeDir, { recursive: true });
  writeFileSync(
    join(activeDir, "m.json"),
    JSON.stringify({ ticket: "XOS-999", session: "foreign", branch: "feat/feature", started: FRESH, worktree: b })
  );

  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = join(a, ".git");
  try {
    const result = processInput(
      { command: "codex exec implement", cwd: a },
      { activeDir, now: new Date("2026-12-14T15:00:00Z"), logPath: join(base, "log.jsonl"), env: {} }
    );
    expect(result.verdict).toBe("BLOCK");
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});
