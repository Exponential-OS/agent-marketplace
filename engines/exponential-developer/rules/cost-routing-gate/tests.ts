import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { processInput, type ProcessOptions } from "./handler";

const tempDirs: string[] = [];
const NOW = new Date("2026-07-04T12:00:00Z");

interface Fixture {
  root: string;
  outside: string;
  markerDir: string;
  logPath: string;
}

function fixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), "cost-routing-gate-"));
  tempDirs.push(base);
  const root = join(base, "repo");
  const outside = join(base, "outside");
  const markerDir = join(base, "home", ".ship-feature", "active");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "docs", "plans"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(markerDir, { recursive: true });
  writeFileSync(join(root, "src", "app.ts"), "export const app = true;\n");
  writeFileSync(join(root, "docs", "plans", "x.md"), "# Plan\n");
  writeFileSync(join(root, "README.md"), "# Repo\n");
  return { root, outside, markerDir, logPath: join(base, "log.jsonl") };
}

function isoMinutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
}

function opts(fx: Fixture, extra: Partial<ProcessOptions> = {}): ProcessOptions {
  return {
    markerDir: fx.markerDir,
    logPath: fx.logPath,
    now: NOW,
    env: {},
    ...extra,
  };
}

function writeMarker(fx: Fixture, name: string, data: Record<string, unknown>): string {
  const path = join(fx.markerDir, name + ".json");
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  return path;
}

function writeFreshMarker(fx: Fixture, data: Record<string, unknown> = {}): void {
  writeMarker(fx, "fresh", {
    ticket: "XOS-206",
    session: "session-a",
    heartbeat: NOW.toISOString().replace(/\.\d+Z$/, "Z"),
    worktree: fx.root,
    ...data,
  });
}

function editPayload(filePath: string, cwd: string) {
  return { tool_name: "Edit", tool_input: { file_path: filePath }, cwd };
}

function writePayload(filePath: string, cwd: string) {
  return { tool_name: "Write", tool_input: { file_path: filePath }, cwd };
}

function bashPayload(command: string, cwd?: string) {
  return cwd === undefined ? { tool_name: "Bash", tool_input: { command } } : { tool_name: "Bash", tool_input: { command }, cwd };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("PASS: no fresh marker, including stale and zombie markers, is a fast no-op", () => {
  const fx = fixture();
  writeMarker(fx, "stale", { heartbeat: isoMinutesAgo(31), worktree: fx.root });
  writeMarker(fx, "started-stale", { started: isoMinutesAgo(31), worktree: fx.root });
  writeFileSync(join(fx.markerDir, "zombie.json"), "{not-json\n");

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("no fresh");
});

test("BLOCK: full production marker shape with worktree blocks source write", () => {
  const fx = fixture();
  writeMarker(fx, "started-real", {
    ticket: "XOS-206",
    session: "session-a",
    branch: "feat/xos-206-cost-routing-teeth",
    started: NOW.toISOString().replace(/\.\d+Z$/, "Z"),
    worktree: fx.root,
  });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("source write");
});

test("PASS: full production marker shape with empty worktree cannot scope", () => {
  const fx = fixture();
  writeMarker(fx, "started-real-noscope", {
    ticket: "XOS-206",
    session: "session-a",
    branch: "feat/xos-206-cost-routing-teeth",
    started: NOW.toISOString().replace(/\.\d+Z$/, "Z"),
    worktree: "",
  });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("none has a resolvable");
});

test("PASS: stale started-only marker without heartbeat is ignored", () => {
  const fx = fixture();
  writeMarker(fx, "started-stale-only", {
    ticket: "XOS-206",
    session: "session-a",
    branch: "feat/xos-206-cost-routing-teeth",
    started: isoMinutesAgo(31),
    worktree: fx.root,
  });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("no fresh");
});

test("BLOCK: marker without started or heartbeat uses fresh file mtime fallback", () => {
  const fx = fixture();
  const marker = writeMarker(fx, "mtime-fresh", {
    ticket: "XOS-206",
    session: "session-a",
    branch: "feat/xos-206-cost-routing-teeth",
    worktree: fx.root,
  });
  utimesSync(marker, NOW, NOW);

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("source write");
});

test("BLOCK: fresh live run Edit source write inside worktree routes to codex exec", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("source write");
  expect(result.message).toContain("WHAT:");
  expect(result.message).toContain("HOW:");
  expect(result.message).toContain("codex exec");
  expect(result.message).not.toContain("Agent");
  expect(result.message).not.toContain("Task");
});

test("BLOCK: fresh live run Write source payload uses real PreToolUse file_path shape", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(writePayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(realpathSync.native(join(fx.root, "src", "app.ts")));
});

test("PASS: fresh live run allows docs/** and any markdown path", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const docs = processInput(editPayload(join(fx.root, "docs", "plans", "x.md"), fx.root), opts(fx));
  const markdown = processInput(writePayload(join(fx.root, "README.md"), fx.root), opts(fx));

  expect(docs.verdict).toBe("PASS");
  expect(markdown.verdict).toBe("PASS");
  expect(docs.reason).toContain("docs/markdown");
  expect(markdown.reason).toContain("docs/markdown");
});

test("PASS: fresh live run write outside any live worktree is not cross-session blocked", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(editPayload(join(fx.outside, "src.ts"), fx.outside), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("outside every fresh");
});

test("PASS: fresh marker with missing, empty, or nonexistent worktree cannot scope", () => {
  const fx = fixture();
  writeMarker(fx, "missing", { heartbeat: NOW.toISOString().replace(/\.\d+Z$/, "Z") });
  writeMarker(fx, "empty", { heartbeat: NOW.toISOString().replace(/\.\d+Z$/, "Z"), worktree: "" });
  writeMarker(fx, "nonexistent", { heartbeat: NOW.toISOString().replace(/\.\d+Z$/, "Z"), worktree: join(fx.root, "missing") });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("none has a resolvable");
});

test("BLOCK: deploy-poll Bash with cwd inside fresh worktree routes to out-of-process Haiku", () => {
  const fx = fixture();
  writeFreshMarker(fx);
  const command = "railway up -y && while true; do railway status; sleep 10; done";

  const result = processInput(bashPayload(command, fx.root), opts(fx));
  const ghWatch = processInput(bashPayload("gh run watch 12345", fx.root), opts(fx));

  expect(result.verdict).toBe("BLOCK");
  expect(ghWatch.verdict).toBe("BLOCK");
  expect(result.message).toContain("WHAT:");
  expect(result.message).toContain("HOW:");
  expect(result.message).toContain("claude --model haiku -p");
  expect(result.message).not.toContain("Agent");
  expect(result.message).not.toContain("Task");
});

test("PASS: same deploy-poll Bash with cwd outside fresh worktree avoids cross-session false positive", () => {
  const fx = fixture();
  writeFreshMarker(fx);
  const command = "railway up -y && while true; do railway status; sleep 10; done";

  const result = processInput(bashPayload(command, fx.outside), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("outside every fresh");
});

test("PASS: one-shot and ambiguous Bash commands are not blocked", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const railway = processInput(bashPayload("railway up -y", fx.root), opts(fx));
  const git = processInput(bashPayload("git status --short", fx.root), opts(fx));
  const benignLoop = processInput(bashPayload("while true; do echo waiting; sleep 1; done", fx.root), opts(fx));

  expect(railway.verdict).toBe("PASS");
  expect(git.verdict).toBe("PASS");
  expect(benignLoop.verdict).toBe("PASS");
});

test("PASS: curl status health loop without deploy primitive is not blocked", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(bashPayload("while true; do curl http://localhost/status; sleep 2; done", fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("not a conservative deploy/poll loop");
});

test("PASS: Bash deploy-loop gate fails open when cwd is absent", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(bashPayload("railway up -y && while true; do railway status; sleep 10; done"), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("cwd absent");
});

test("PASS: COST_ROUTING_GATE_OFF=1 bypasses intended blocks", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx, { env: { COST_ROUTING_GATE_OFF: "1" } }));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("COST_ROUTING_GATE_OFF=1");
});

test("PASS: handler crash fails open and logs FAIL_OPEN", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx, { fs: { readdirSync: () => {
    throw new Error("boom");
  } } }));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("fail-open");
  const rows = readFileSync(fx.logPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(rows.at(-1)?.verdict).toBe("FAIL_OPEN");
  expect(rows.at(-1)?.rule_slug).toBe("cost-routing-gate");
});

test("logs PASS and BLOCK decisions to injected JSONL path", () => {
  const fx = fixture();
  writeFreshMarker(fx);

  processInput(editPayload(join(fx.root, "docs", "plans", "x.md"), fx.root), opts(fx));
  processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(existsSync(fx.logPath)).toBe(true);
  const rows = readFileSync(fx.logPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(rows.map((row) => row.verdict)).toEqual(["PASS", "BLOCK"]);
  expect(rows.every((row) => row.rule_slug === "cost-routing-gate")).toBe(true);
  expect(rows.every((row) => typeof row.tool === "string")).toBe(true);
});

// ── XOS-418: the stdin fix must not regress silently ────────────────────────
//
// This ticket's own thesis is that a prose instruction nobody executes does not
// fire. Shipping "remember to write `< /dev/null`" as prose would repeat exactly
// that mistake, so the negative assertion is a STANDING check.
//
// It DISCOVERS files rather than enumerating them. An enumerated list guards the
// four files that were wrong on the day it was written and lets a dispatch added
// in a NEW file regress silently — which is the same prose-regression class, one
// level up. (Rumsfeld Matrix: an exhaustive list is the bug.)
//
// Asserted negatively on purpose: a count of correct lines passes while a new
// site is missed. During this very change a `grep -c "< /dev/null" >= 3` reported
// PASS with four occurrences while three dispatch sites still lacked it.
const PLUGIN_ROOT = join(import.meta.dir, "../..");

// Surfaces that are NOT live dispatch instructions, and must keep the bare string:
//   - gate detectors + any test/audit/watch file (their JOB is to match it)
//   - docs/plans and CHANGELOG (HISTORICAL records of what past versions said —
//     rewriting them would falsify history, and nobody executes a changelog)
const NON_INSTRUCTION_SURFACE =
  /(^|\/)(tests|AUDIT|WATCH)\.ts$|(^|\/)design-review-gate(\/|$)|(^|\/)docs\/plans(\/|$)|(^|\/)CHANGELOG\.md$/;

// Lines that MENTION codex exec without instructing a dispatch: prohibitions,
// back-references, and this ticket's own two anti-instructions.
const NOT_A_DISPATCH = /hand-roll|before any Stage-4|Do NOT add|Do NOT build|skip-git-repo-check/i;

function discoverDispatchFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = full.slice(PLUGIN_ROOT.length + 1);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      discoverDispatchFiles(full, found);
      continue;
    }
    if (!/\.(md|ts|json|sh)$/.test(entry.name)) continue;
    if (NON_INSTRUCTION_SURFACE.test(rel)) continue;
    if (readFileSync(full, "utf8").includes("codex exec")) found.push(full);
  }
  return found;
}

test("XOS-418: no documented codex exec dispatch omits `< /dev/null`", () => {
  const files = discoverDispatchFiles(PLUGIN_ROOT);
  // Discovery must actually find something; a regex typo that matched everything
  // would otherwise make this test vacuously green.
  expect(files.length).toBeGreaterThan(0);

  const offenders: string[] = [];
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (!line.includes("codex exec")) return;
      if (NOT_A_DISPATCH.test(line)) return;
      if (line.includes("/dev/null")) return;
      offenders.push(`${file.slice(PLUGIN_ROOT.length + 1)}:${i + 1}`);
    });
  }
  expect(offenders).toEqual([]);
});

test("XOS-418: the fix is not cargo-culted into --skip-git-repo-check", () => {
  // The flag is a DIFFERENT check and was never the cause: a `git worktree add`
  // target satisfies it on its own, including under /tmp. Adding it to a dispatch
  // would globally disable a safety mechanism to fix a symptom it never produced.
  const offenders: string[] = [];
  for (const file of discoverDispatchFiles(PLUGIN_ROOT)) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (line.includes("codex exec") && line.includes("--skip-git-repo-check")) {
        offenders.push(`${file.slice(PLUGIN_ROOT.length + 1)}:${i + 1}`);
      }
    });
  }
  expect(offenders).toEqual([]);
});


// XOS-364. Every marker in this suite carried EITHER `heartbeat` OR `started`, never both
// -- measured: 5 markers with heartbeat, 0 with both. The ordering bug only manifests when
// both are present, so a 20-test green suite was structurally incapable of seeing it while
// production (where `writeActiveMarker` always emits `started`) took the other branch every
// single time. These two tests exist to make the order itself falsifiable.
test("XOS-364: a fresh heartbeat wins over an old started (the case no marker here had)", () => {
  const fx = fixture();
  writeMarker(fx, "both-live", {
    ticket: "XOS-364",
    session: "session-live",
    started: isoMinutesAgo(33000),
    heartbeat: isoMinutesAgo(2),
    worktree: fx.root,
  });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  // Live run -> the gate engages. Under the old started-first order this marker read as
  // 33000 minutes stale and the gate went quiet.
  expect(result.verdict).toBe("BLOCK");
  expect(result.reason).toContain("source write");
});

test("XOS-364: a stale heartbeat loses to a fresh started — liveness, not claim age", () => {
  const fx = fixture();
  writeMarker(fx, "both-dead", {
    ticket: "XOS-364",
    session: "session-dead",
    started: isoMinutesAgo(2),
    heartbeat: isoMinutesAgo(400),
    worktree: fx.root,
  });

  const result = processInput(editPayload(join(fx.root, "src", "app.ts"), fx.root), opts(fx));

  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("no fresh");
});

const HANDLER = Bun.fileURLToPath(new URL("./handler.ts", import.meta.url));
const BLOCK_HOME = realpathSync(mkdtempSync(join(tmpdir(), "crg-exit-contract-")));
const CRG_ACTIVE = join(BLOCK_HOME, ".ship-feature", "active");
mkdirSync(CRG_ACTIVE, { recursive: true });
const CRG_REPO = realpathSync(mkdtempSync(join(tmpdir(), "crg-exit-repo-")));
mkdirSync(join(CRG_REPO, "src"), { recursive: true });
writeFileSync(
  join(CRG_ACTIVE, "live.json"),
  JSON.stringify({
    ticket: "XOS-478",
    session: "exit-contract",
    heartbeat: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    worktree: CRG_REPO,
  })
);
const BLOCK_PAYLOAD = {
  tool_name: "Write",
  tool_input: { file_path: join(CRG_REPO, "src", "app.ts") },
  cwd: CRG_REPO,
};


// XOS-478 exit contract, pinned by SPAWNING the real handler. Asserting the contract from
// inside the test process is what let this sit broken in three gates at once: every suite
// called processInput() and checked the returned verdict, and the verdict was always
// correct. The defect was one line further on, in how the process TERMINATED -- `exit 1` is
// a non-blocking PreToolUse error, so the host discards the deny JSON and runs the tool.
// A unit test of the pure function cannot see that. Only the process can.
test("XOS-478: hook mode exits 0 on BLOCK and still emits the deny JSON", () => {
  const result = Bun.spawnSync([process.execPath, "run", HANDLER], {
    stdin: new TextEncoder().encode(JSON.stringify(BLOCK_PAYLOAD)),
    env: { ...process.env, HOME: BLOCK_HOME },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = new TextDecoder().decode(result.stdout);

  // exit 0 ALONE would be a silent allow, which is strictly worse than the bug. Both halves
  // of the contract have to hold together: the deny must be in stdout AND the code must be 0.
  expect(out).toContain('"permissionDecision":"deny"');
  expect(out).toContain('"verdict":"BLOCK"');
  expect(result.exitCode).toBe(0);
});

test("XOS-478: direct CLI mode still exits 1 on BLOCK, for scripts and tests", () => {
  const result = Bun.spawnSync([process.execPath, "run", HANDLER, JSON.stringify(BLOCK_PAYLOAD)], {
    env: { ...process.env, HOME: BLOCK_HOME },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(result.exitCode).toBe(1);
});
