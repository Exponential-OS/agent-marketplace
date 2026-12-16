import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../hooks/scripts/_git-sync-push.sh", import.meta.url));
const firstPath = "a file [draft].md";
const secondPath = "z-note.md";
const env = { ...process.env, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const gitTestTimeout = 30_000;
let root: string;
let local: string;

function git(repo: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", repo, ...args], { env });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

function commit(repo: string, content: string) {
  writeFileSync(join(repo, firstPath), `${content}\n`);
  writeFileSync(join(repo, secondPath), `${content}\n`);
  git(repo, "add", "--all");
  git(repo, "commit", "-qm", content);
}

function sync(label: string) {
  const logFile = join(root, `${label}.log`);
  const traceFile = join(root, `${label}.trace`);
  const result = Bun.spawnSync(
    ["bash", "-c", 'source "$1"; git_sync_push "$2" main "$3"', "_", script, local, logFile],
    { env: { ...env, GIT_TRACE: traceFile } },
  );
  expect(result.exitCode).toBe(1);
  return {
    log: readFileSync(logFile, "utf8"),
    trace: readFileSync(traceFile, "utf8"),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sync push "));
  local = join(root, "local");
  const origin = join(root, "origin.git");
  const upstream = join(root, "upstream");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, local);
  git(local, "config", "user.name", "Test");
  git(local, "config", "user.email", "test@example.com");
  commit(local, "base");
  git(local, "push", "-q", "origin", "main");
  git(root, "clone", "-q", origin, upstream);
  git(upstream, "config", "user.name", "Test");
  git(upstream, "config", "user.email", "test@example.com");
  commit(upstream, "upstream change");
  git(upstream, "push", "-q", "origin", "main");
  commit(local, "local change");
}, gitTestTimeout);

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("distinguishes a Git refusal with a clean index from an unmerged index", () => {
  const hook = join(local, ".git", "hooks", "pre-rebase");
  writeFileSync(hook, '#!/bin/sh\necho "test hook declined the rebase" >&2\nexit 1\n');
  chmodSync(hook, 0o755);

  expect(git(local, "ls-files", "-u")).toBe("");
  const clean = sync("clean-index");
  expect(clean.log).toContain("test hook declined the rebase");
  const cleanLines = clean.log.trimEnd().split("\n");
  const gitError = cleanLines.at(-2);
  expect(gitError).toContain("The pre-rebase hook refused to rebase.");
  expect(cleanLines.at(-1)).toContain(`auto-rebase failed: ${gitError}; local commits left intact + unpushed`);
  expect(clean.log).not.toContain("content conflict");
  expect(clean.trace).toContain("rebase --autostash");
  expect(clean.trace).not.toContain("rebase --abort");

  const merge = Bun.spawnSync(["git", "-C", local, "merge", "origin/main"], { env });
  expect(merge.exitCode).toBe(1);
  expect(git(local, "ls-files", "-u").split("\n")).toHaveLength(6);

  const blocked = sync("unmerged-index");
  const blocker = "the index has unmerged entries; rebase --autostash cannot run";
  expect(blocked.log).toContain(blocker);
  expect(clean.log).not.toContain(blocker);
  expect(blocked.log).not.toContain("auto-rebase failed:");
  expect(blocked.log.match(/unmerged path:/g)).toHaveLength(2);
  expect(blocked.log).toContain("  unmerged path: a\\ file\\ \\[draft\\].md\n");
  expect(blocked.log).toContain(`  unmerged path: ${secondPath}\n`);
  expect(blocked.trace).not.toContain("rebase --autostash");
  expect(blocked.trace).not.toContain("rebase --abort");

  const remediation = `git -C ${local.replaceAll(" ", "\\ ")} --literal-pathspecs checkout origin/main -- a\\ file\\ \\[draft\\].md`;
  expect(blocked.log).toContain(`  ${remediation}\n`);
  const checkout = Bun.spawnSync(["bash", "-c", remediation], { env });
  expect(checkout.exitCode).toBe(0);
  expect(readFileSync(join(local, firstPath), "utf8")).toBe("upstream change\n");
  const unmerged = git(local, "ls-files", "-u");
  expect(unmerged).not.toContain(firstPath);
  expect(unmerged).toContain(secondPath);
}, gitTestTimeout);

test("logs Git's content conflict and aborts the rebase it started", () => {
  const head = git(local, "rev-parse", "HEAD");
  const { log, trace } = sync("rebase-conflict");
  const lines = log.trimEnd().split("\n");
  const gitError = lines.at(-2);
  expect(gitError).toMatch(/could not apply/i);
  expect(lines.at(-1)).toContain(`auto-rebase failed: ${gitError}; local commits left intact + unpushed`);
  expect(trace).toContain("rebase --abort");
  expect(log).not.toContain("no rebase in progress");
  expect(git(local, "rev-parse", "HEAD")).toBe(head);
  expect(git(local, "ls-files", "-u")).toBe("");
  expect(git(local, "status", "--porcelain")).toBe("");
}, gitTestTimeout);
