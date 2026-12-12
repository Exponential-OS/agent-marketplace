import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { processInput, type ProcessOptions } from "./handler";

const fakeHome = "/Users/tester";
const sharedRepoName = "cyborg";
const sharedRepoShell = `~/${sharedRepoName}`;
const primary = `${fakeHome}/cyborg`;
const linked = "/tmp/cyborg-xyz";
const nonShared = `${fakeHome}/aiprojects/foo`;
const tempDirs: string[] = [];

function tempLog(): string {
  const dir = mkdtempSync(join(tmpdir(), "sdlc-worktree-isolation-test-"));
  tempDirs.push(dir);
  return join(dir, "log.jsonl");
}

function options(): ProcessOptions {
  const logPath = tempLog();
  return {
    homeDir: fakeHome,
    sharedRepos: [sharedRepoShell],
    logPath,
    now: new Date("2026-06-09T12:00:00Z"),
    realpath(path: string): string {
      return resolve(path);
    },
    resolveGitToplevel(target: string): string | null {
      const normalized = resolve(target);
      if (normalized === primary || normalized.startsWith(primary + "/")) return primary;
      if (normalized === linked || normalized.startsWith(linked + "/")) return linked;
      if (normalized === nonShared || normalized.startsWith(nonShared + "/")) return nonShared;
      return normalized;
    },
    resolvePrimaryWorktree(repo: string): string | null {
      return resolve(repo) === primary ? primary : null;
    },
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("BLOCK: git -C shared repo commit -m x from a non-worktree cwd", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} commit -m x`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
  expect(result.message).toContain("WHAT:");
  expect(result.message).toContain("HOW:");
});

test("BLOCK: bare git commit with cwd at shared primary", () => {
  const result = processInput({ command: "git commit -m x", cwd: primary }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});

test("PASS: git -C /tmp/cyborg-xyz commit in linked worktree", () => {
  const result = processInput({ command: "git -C /tmp/cyborg-xyz commit -m x", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(linked);
  expect(result.reason).toContain("not a designated shared primary checkout");
});

test("PASS: git -C shared repo status is read-only", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} status`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(primary);
});

test("PASS: git -C shared repo worktree add is allowlisted", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} worktree add /tmp/x`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.reason).toContain("worktree");
});

test("PASS: git -C ~/aiprojects/foo commit is non-designated", () => {
  const result = processInput({ command: "git -C ~/aiprojects/foo commit -m x", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(nonShared);
});

test("PASS: git -C shared repo fetch is read-only allowlisted", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} fetch`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
});

test("PASS: git -C shared repo pull --ff-only is safe fast-forward sync", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} pull --ff-only`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(primary);
  expect(result.reason).toContain("idempotent fast-forward sync");
});

test("PASS: git -C shared repo pull --ff-only origin main is safe fast-forward sync", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} pull --ff-only origin main`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(primary);
  expect(result.reason).toContain("idempotent fast-forward sync");
});

test("BLOCK: git -C shared repo pull without --ff-only mutates the primary checkout", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} pull`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});

test("BLOCK: unknown git subcommand against primary checkout fails closed", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} frobnicate`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
  expect(result.reason).toContain("unrecognized subcommand");
  expect(result.reason).toContain("fail-closed");
});

test("PASS: unknown git subcommand in non-shared repo does not over-block", () => {
  const result = processInput({ command: "git -C /tmp/other frobnicate", cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe("/tmp/other");
  expect(result.reason).toContain("target is not a designated shared primary checkout");
});

test("PASS: git -C shared repo branch -a is read-only allowlisted", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} branch -a`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
});

test("BLOCK: compound command blocks mutating git after non-git clause", () => {
  const result = processInput({ command: `echo hi && git -C ${sharedRepoShell} commit -m x`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});

test("PASS: compound command allows multiple read-only git operations", () => {
  const result = processInput({ command: `git -C ${sharedRepoShell} status && git -C ${sharedRepoShell} log`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("PASS");
});

test("BLOCK: compound command blocks when later git clause hits primary", () => {
  const result = processInput({ command: `git -C /tmp/wt commit && git -C ${sharedRepoShell} add .`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});

test("BLOCK: subshell cd into primary applies to bare git invocation", () => {
  const result = processInput({ command: `(cd ${sharedRepoShell} && git commit -m x)`, cwd: "/tmp" }, options());
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});

// ── XOS-478: the HOST contract, not the handler's opinion ──────────────────────
// Every test above calls processInput() directly and asserts the verdict. All 17 of
// them passed while this gate had never once refused a command, because exit 1 is a
// NON-BLOCKING PreToolUse error: the host discards the stdout deny JSON and runs the
// command. A verdict is not an enforcement. These spawn the real process.
import { mkdirSync } from "fs";

function spawnHandler(payload: unknown, home: string, direct = false) {
  const handler = join(import.meta.dir, "handler.ts");
  const args = direct
    ? [process.execPath, "run", handler, JSON.stringify(payload)]
    : [process.execPath, "run", handler];
  const res = Bun.spawnSync(args, {
    env: { ...process.env, HOME: home },
    stdin: direct ? undefined : new TextEncoder().encode(JSON.stringify(payload)),
  });
  return { code: res.exitCode, stdout: res.stdout.toString(), stderr: res.stderr.toString() };
}

function seededShared() {
  const home = mkdtempSync(join(tmpdir(), "xos478-home-"));
  tempDirs.push(home);
  mkdirSync(join(home, "cyborg"), { recursive: true });
  return home;
}

test("HOST CONTRACT: hook-mode BLOCK exits 0 and carries permissionDecision deny", () => {
  const home = seededShared();
  const r = spawnHandler(
    { tool_name: "Bash", tool_input: { command: "git commit -m x" }, cwd: join(home, "cyborg") },
    home,
  );
  const parsed = JSON.parse(r.stdout);
  expect(Object.keys(parsed).sort()).toEqual(["hookSpecificOutput", "systemMessage"]);
  expect(parsed.systemMessage.trim().length).toBeGreaterThan(0);
  // exit 1 here would be a silent fail-open — the whole point of XOS-478.
  expect(r.code).toBe(0);
  expect(parsed.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
  expect(parsed.hookSpecificOutput?.permissionDecision).toBe("deny");
  expect(String(parsed.hookSpecificOutput?.permissionDecisionReason ?? "")).not.toBe("");
});

test("HOST CONTRACT: a BLOCK must never exit 1 in hook mode", () => {
  const home = seededShared();
  const r = spawnHandler(
    { tool_name: "Bash", tool_input: { command: "git reset --hard" }, cwd: join(home, "cyborg") },
    home,
  );
  expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  expect(r.code).toBe(0);
});

test("HOST CONTRACT: direct CLI mode keeps exit 1 on BLOCK for scripts", () => {
  const home = seededShared();
  const r = spawnHandler(
    { tool_name: "Bash", tool_input: { command: "git commit -m x" }, cwd: join(home, "cyborg") },
    home,
    true,
  );
  expect(JSON.parse(r.stdout).verdict).toBe("BLOCK");
  expect(r.code).toBe(1);
});

test("HOST CONTRACT: hook-mode PASS exits 0 with no deny payload", () => {
  const home = seededShared();
  const r = spawnHandler(
    { tool_name: "Bash", tool_input: { command: "git status" }, cwd: join(home, "cyborg") },
    home,
  );
  const parsed = JSON.parse(r.stdout);
  expect(parsed).toEqual({});
  expect(parsed.systemMessage).toBeUndefined();
  expect(r.code).toBe(0);
  expect(parsed.hookSpecificOutput).toBeUndefined();
});

test("HOST CONTRACT: stdout contains exactly one JSON document and one terminating newline", () => {
  const home = seededShared();
  for (const command of ["git commit -m x", "git status"]) {
    const r = spawnHandler({ tool_name: "Bash", tool_input: { command }, cwd: join(home, "cyborg") }, home);
    const parsed = JSON.parse(r.stdout);
    expect(r.stdout).toBe(JSON.stringify(parsed) + "\n");
    expect(r.stdout.split("\n")).toHaveLength(2);
  }
});

// --- XOS-492: the designation was a path someone had to be told, and both hand-written
// values were wrong. The shipped default pointed at a one-entry stub directory; the other
// copy named a SUBDIRECTORY of a workspace repo rather than the checkout itself. So the
// gate guarded a subdirectory and permitted the repo root that nine worktrees shared.
//
// Discovery replaces the list: a target is a shared primary iff its repo has more than
// one worktree AND the target IS that repo's primary worktree. Read off the git TARGET,
// never the cwd — `git -C <primary> commit` from inside a worktree is the likeliest real
// violation, and a cwd-worded predicate permits it. (That refinement came from a peer
// re-running my predicate; my first wording read cwd twice.)

function discoveryOptions(worktreeCount: number): ProcessOptions {
  return { ...options(), sharedRepos: [], readWorktrees: () => ({ primary, count: worktreeCount }) };
}

test("XOS-492 BLOCK: discovery blocks a mutating op on the primary with NO configured repos", () => {
  const result = processInput(
    { command: `git -C ${sharedRepoShell} commit -m x`, cwd: linked },
    discoveryOptions(9)
  );
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
  expect(result.message).toContain("WHAT:");
  expect(result.message).toContain("HOW:");
});

test("XOS-492: a single-worktree repo is MEASURABLY unprotected, not silently unconfigured", () => {
  // The whole point of discovery over configuration: "nothing to protect" becomes a fact
  // a reader can check, instead of an empty list that looks identical to a working gate.
  const result = processInput(
    { command: `git -C ${sharedRepoShell} commit -m x`, cwd: "/tmp" },
    discoveryOptions(1)
  );
  expect(result.verdict).toBe("PASS");
  // NOT just toContain("worktree") — the mutating-op reason already says "mutates
  // repository, index, or worktree state", so that assertion passes against the unfixed
  // handler and proves nothing. Assert the measured COUNT, which cannot already be there.
  expect(result.reason).toContain("1 worktree");
});

test("XOS-492 regression guard: the TARGET governs, not the cwd", () => {
  // Inverse of the blocking case. A cwd-worded predicate would wrongly BLOCK here,
  // because the cwd IS the primary while the thing being mutated is a linked worktree.
  const result = processInput(
    { command: `git -C ${linked} commit -m x`, cwd: primary },
    discoveryOptions(9)
  );
  expect(result.verdict).toBe("PASS");
  expect(result.target).toBe(linked);
});

test("XOS-492 regression guard: an explicit configured repo still blocks with one worktree", () => {
  // Discovery is additive. The override exists for a repo that has no worktrees yet.
  const result = processInput(
    { command: `git -C ${sharedRepoShell} commit -m x`, cwd: "/tmp" },
    { ...options(), readWorktrees: () => ({ primary, count: 1 }) }
  );
  expect(result.verdict).toBe("BLOCK");
  expect(result.target).toBe(primary);
});
