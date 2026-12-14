#!/usr/bin/env bun
/**
 * handler.ts - sdlc-worktree-isolation enforcement.
 *
 * Blocks mutating git operations against designated shared primary checkouts.
 * Linked worktrees are allowed; read-only git operations are allowed. This
 * coordinates the filesystem side of SDLC isolation, while sdlc-work-claim
 * coordinates Linear tickets.
 *
 * Direct input:
 *   { "command": "git -C <shared-repo> commit -m x", "cwd": "/tmp" }
 *
 * PreToolUse input:
 *   { "tool_name": "Bash", "tool_input": { "command": "..." }, "cwd": "..." }
 *
 * Output JSON:
 *   { verdict, target, reason, message }
 *
 * Exit:
 *   0 PASS
 *   0 hook-mode BLOCK (deny JSON); 1 argv-mode BLOCK or handler error
 */

import { appendFileSync, existsSync, readFileSync, realpathSync } from "fs";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, resolve } from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

export const SLUG = "sdlc-worktree-isolation";
export const DEFAULT_SHARED_REPOS = [join(homedir(), "cyborg")];
export const MUTATING_SUBCOMMANDS = [
  "commit",
  "add",
  "merge",
  "rebase",
  "reset",
  "rm",
  "mv",
  "checkout",
  "switch",
  "cherry-pick",
  "apply",
  "restore",
  "push",
] as const;
const PULL_FF_ONLY_LABEL = "pull --ff-only";
export const READ_ONLY_ALLOWLIST = [
  "status",
  "log",
  "diff",
  "show",
  "fetch",
  PULL_FF_ONLY_LABEL,
  "branch",
  "branch -a",
  "worktree",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "cat-file",
  "blame",
  "remote -v",
  "config --get",
] as const;
// Composite allowlist entries are handled by dedicated classifiers below.
const ALWAYS_READ_ONLY_SUBCOMMANDS = new Set<string>(
  READ_ONLY_ALLOWLIST.filter((entry) => !entry.includes(" ") && entry !== "branch" && entry !== "worktree")
);

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(HERE, "manifest.json");
const LOG_PATH = join(homedir(), ".cyborg-enforcement-log.jsonl");

type Verdict = "PASS" | "BLOCK";
type OperationKind = "mutating" | "read-only" | "unknown";

interface HandlerInput {
  command?: unknown;
  cwd?: unknown;
  tool_name?: unknown;
  tool?: unknown;
  tool_input?: unknown;
  input?: unknown;
}

export interface HandlerOutput {
  verdict: Verdict;
  target: string;
  reason: string;
  message: string;
}

interface GitInvocation {
  subcommand: string | null;
  args: string[];
  cPath?: string;
  cwd?: string;
}

interface OperationClassification {
  kind: OperationKind;
  reason: string;
}

export interface ProcessOptions {
  homeDir?: string;
  sharedRepos?: string[];
  logPath?: string;
  now?: Date;
  realpath?: (path: string) => string;
  resolveGitToplevel?: (target: string) => string | null;
  resolvePrimaryWorktree?: (repo: string) => string | null;
  readWorktrees?: (repo: string) => WorktreeInfo | null;
}

function isoNow(now = new Date()): string {
  return now.toISOString().replace(/\.\d+Z$/, "Z");
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

function readSharedReposFromManifest(): string[] {
  if (!existsSync(MANIFEST_PATH)) return DEFAULT_SHARED_REPOS.slice();
  try {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as { shared_repos?: unknown };
    if (!Array.isArray(manifest.shared_repos)) return DEFAULT_SHARED_REPOS.slice();
    const repos = manifest.shared_repos.filter((item): item is string => typeof item === "string" && item.trim() !== "");
    return repos.length > 0 ? repos : DEFAULT_SHARED_REPOS.slice();
  } catch {
    return DEFAULT_SHARED_REPOS.slice();
  }
}

/** What this gate is ACTUALLY defending, and whether that is a real git repository.
 *
 * XOS-478 audit: the shipped default is `~/cyborg`. On the machine this plugin was built on
 * that path exists as a stub holding one subdirectory and no `.git`, while the real shared
 * working copy is a different path entirely. So the gate resolved a path, found no repo there,
 * matched no cwd, and returned `{}` for every command -- protection that reads as ON in
 * `hooks.json`, passes its own 22 tests, and is cited by the SDLC WORK-CLAIM INVARIANT, while
 * blocking nothing from any cwd.
 *
 * A plugin shipping to other people cannot know where their shared checkout is, so the fix is
 * NOT a better hardcoded default -- it is refusing to be silent about defending nothing. This
 * reports once at SessionStart; it deliberately does not change which commands BLOCK, because
 * widening that is a policy decision (see the ticket) and a per-command warning is the
 * accurate-noise failure that gets gates deleted. */
export interface SharedRepoCoverage {
  configured: string;
  resolved: string;
  exists: boolean;
  isGitRepo: boolean;
  /** The configured form starts with `~`, which `expandPath` does NOT expand, so the matcher
   * resolves it against cwd and can never match the intended directory. Reported separately
   * because the filesystem check below expands it: without this flag the report would say a
   * path exists while the gate is looking somewhere else entirely. */
  tildeNotExpandedByMatcher: boolean;
  /** Relative config: resolves against whatever cwd the process has, so this snapshot need not
   * match what a later invocation resolves. Unmatchable for reporting purposes, but it is a
   * DIFFERENT cause from the tilde case and says so. */
  relativeToCwd: boolean;
}

export function sharedRepoCoverage(repos: string[] = readSharedReposFromManifest(), cwd = process.cwd()): SharedRepoCoverage[] {
  return repos.map((configured) => {
    const tildeNotExpandedByMatcher = configured.startsWith("~");
    // A RELATIVE config resolves against whatever cwd the process has, so this snapshot
    // (SessionStart's cwd) need not match what a later PreToolUse invocation resolves. Treated
    // like the ~ case: reported as unmatchable rather than asserted as covered.
    const relativeToCwd = !tildeNotExpandedByMatcher && !isAbsolute(configured);
    // Expand `~` for the FILESYSTEM check so the report describes reality, and flag it above
    // so the report also describes what the matcher will do with it.
    const forFilesystem = tildeNotExpandedByMatcher
      ? join(homedir(), configured.slice(1).replace(/^\/+/, ""))
      : configured;
    let resolved = forFilesystem;
    try {
      resolved = expandPath(forFilesystem, cwd, {});
    } catch {
      /* keep the expanded form: an unresolvable path is reported, not thrown */
    }
    const exists = existsSync(resolved);
    // A WORKING COPY has `.git` (dir for a primary checkout, file for a linked worktree).
    // A directory inside a repo does NOT, which is the other half of this audit: the cyborg
    // copy of this rule points at a SUBDIRECTORY, so the repo root -- the most natural cwd for
    // a mutating command -- was never covered even where its path was otherwise right.
    const isGitRepo = exists && existsSync(join(resolved, ".git"));
    return { configured, resolved, exists, isGitRepo, tildeNotExpandedByMatcher, relativeToCwd };
  });
}

/** Describes what the matcher CAN match, which is a narrower claim than "you are protected".
 *
 * The first version of this said "defending NOTHING - no git mutation can be blocked from any
 * cwd" whenever no configured path was a git working-copy ROOT. A cross-family jury showed
 * that is false, and I had the counter-evidence in hand already: the matcher prefix-matches a
 * cwd against the configured path, so a path that is a SUBDIRECTORY of a repo still blocks
 * mutations whose cwd sits under it. Claiming otherwise is the same overclaim this gate was
 * being fixed for, one layer up.
 *
 * So each line now states only what is checkable, and the aggregate warning fires only when NO
 * configured path EXISTS -- the one case where nothing can match. */
export function coverageReport(coverage: SharedRepoCoverage[] = sharedRepoCoverage()): string[] {
  const lines = coverage.map((c) => {
    const prefix = `sdlc-worktree-isolation: ${c.configured}`;
    if (c.tildeNotExpandedByMatcher) {
      return `${prefix} - this matcher does not expand ~, so it is resolved against the current directory, NOT ${c.resolved}. Use an absolute path.`;
    }
    if (c.relativeToCwd) {
      return `${prefix} is relative, so it resolves against whatever directory each invocation runs in. Use an absolute path.`;
    }
    if (!c.exists) {
      return `${prefix} does not exist, so no directory can match it.`;
    }
    if (!c.isGitRepo) {
      return `${prefix} exists but is not a git working copy (no .git). Mutations under it still match; if you meant a shared checkout, point at the directory that CONTAINS .git.`;
    }
    return `${prefix} - matching mutations under this working copy.`;
  });
  if (coverage.length === 0) {
    lines.push(
      "WARNING: shared-checkout isolation has no shared repository configured, so no git " +
      "mutation can be blocked. Set shared_repos in rules/sdlc-worktree-isolation/manifest.json " +
      "to your shared checkout's ROOT (the directory containing .git), then start a new session."
    );
  } else if (!coverage.some((c) => c.exists && !c.tildeNotExpandedByMatcher && !c.relativeToCwd)) {
    lines.push(
      "WARNING: shared-checkout isolation can match NOTHING - every configured path above is " +
      "missing, relative, or a ~ form this matcher does not expand. Use an absolute path to your shared " +
      "checkout's ROOT in rules/sdlc-worktree-isolation/manifest.json, then start a new session."
    );
  } else if (!coverage.some((c) => c.isGitRepo && !c.tildeNotExpandedByMatcher && !c.relativeToCwd)) {
    lines.push(
      "NOTE: no configured path is a git working-copy root, so these may not be the shared " +
      "checkout you meant. Mutations under them are still matched."
    );
  }
  return lines;
}

function log(output: HandlerOutput, options: ProcessOptions): void {
  const path = options.logPath ?? LOG_PATH;
  const rec = {
    ts: isoNow(options.now),
    slug: SLUG,
    rule_slug: SLUG,
    verdict: output.verdict,
    target: output.target,
    reason: output.reason,
  };
  try {
    appendFileSync(path, JSON.stringify(rec) + "\n");
  } catch {
    /* telemetry must not mask the enforcement verdict */
  }
}

function expandHome(path: string, homeDir: string): string {
  if (path === "~") return homeDir;
  if (path.startsWith("~/")) return join(homeDir, path.slice(2));
  return path;
}

function defaultRealpath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function resolvePath(path: string, baseCwd: string, options: ProcessOptions): string {
  const expanded = expandHome(path, options.homeDir ?? homedir());
  const absolute = isAbsolute(expanded) ? expanded : resolve(baseCwd, expanded);
  return (options.realpath ?? defaultRealpath)(absolute);
}

function runGit(args: string[]): string | null {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

function defaultResolveGitToplevel(target: string): string | null {
  const out = runGit(["-C", target, "rev-parse", "--show-toplevel"]);
  return out ? defaultRealpath(out) : null;
}

function parsePrimaryWorktree(porcelain: string): string | null {
  const firstWorktreeLine = porcelain.split("\n").find((line) => line.startsWith("worktree "));
  return firstWorktreeLine ? firstWorktreeLine.slice("worktree ".length).trim() : null;
}

function defaultResolvePrimaryWorktree(repo: string): string | null {
  const out = runGit(["-C", repo, "worktree", "list", "--porcelain"]);
  const parsed = out ? parsePrimaryWorktree(out) : null;
  return parsed ? defaultRealpath(parsed) : null;
}

/**
 * XOS-492. The primary worktree and how many worktrees share the repo, from ONE
 * observation.
 *
 * Deliberately one subprocess rather than reusing defaultResolvePrimaryWorktree and
 * counting separately. Two calls are two observations, and a cross-family review showed
 * the failure that buys: if primary resolution succeeds and the count call then fails, a
 * count of 0 reads as "not shared" and the gate permits the mutation while reporting
 * "nothing is shared". One call either yields both facts or neither, which removes that
 * state instead of patching it.
 *
 * `-z` rather than line-splitting: records are NUL-framed, so a repo path containing a
 * newline or trailing whitespace parses exactly. Line-splitting plus `.trim()` silently
 * mis-parses both, and here the parsed path IS the predicate — an exotic path would make
 * the gate quietly stop matching. Verified supported on git 2.54.0.
 *
 * `prunable` entries are excluded: a deleted checkout whose registration lingers is not a
 * live collision, and counting it would keep the primary blocked until someone prunes.
 * `locked` entries ARE counted — locking prevents administrative removal, not use.
 */
interface WorktreeInfo {
  primary: string;
  count: number;
}

function parseWorktreePorcelainZ(out: string): WorktreeInfo | null {
  const records = out.split("\0\0").filter((record) => record.length > 0);
  let primary: string | null = null;
  let count = 0;
  for (const record of records) {
    const attrs = record.split("\0");
    const head = attrs.find((attr) => attr.startsWith("worktree "));
    if (!head) continue;
    const path = head.slice("worktree ".length);
    if (primary === null) primary = path;
    if (attrs.some((attr) => attr === "prunable" || attr.startsWith("prunable "))) continue;
    count += 1;
  }
  return primary === null ? null : { primary: defaultRealpath(primary), count };
}

function defaultReadWorktrees(repo: string): WorktreeInfo | null {
  const out = runGit(["-C", repo, "worktree", "list", "--porcelain", "-z"]);
  return out ? parseWorktreePorcelainZ(out) : null;
}

export function tokenizeShell(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const push = () => {
    if (current !== "") {
      tokens.push(current);
      current = "";
    }
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\") escaped = true;
      else current += ch;
      continue;
    }

    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      continue;
    }
    if (ch === "&" || ch === "|" || ch === ";") {
      push();
      if ((ch === "&" || ch === "|") && command[i + 1] === ch) {
        tokens.push(ch + ch);
        i++;
      } else {
        tokens.push(ch);
      }
      continue;
    }
    if (ch === "(" || ch === ")") {
      push();
      tokens.push(ch);
      continue;
    }
    current += ch;
  }
  push();
  return tokens;
}

function isSeparator(token: string): boolean {
  return token === "&&" || token === "||" || token === "|" || token === ";" || token === "&";
}

function isSubshellBoundary(token: string): boolean {
  return token === "(" || token === ")";
}

function isGitToken(token: string): boolean {
  return token === "git" || token.endsWith("/git");
}

function joinShellPath(currentCwd: string, cdPath: string): string {
  if (cdPath === "~" || cdPath.startsWith("~/") || isAbsolute(cdPath)) return cdPath;
  return join(currentCwd, cdPath);
}

function extractCdPath(tokens: string[]): string | null {
  if (tokens[0] !== "cd") return null;

  let i = 1;
  for (; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "--") {
      i++;
      break;
    }
    if (token !== "-" && token.startsWith("-")) continue;
    break;
  }

  return tokens[i] ?? "~";
}

function parseGitInvocation(args: string[], cwd?: string): GitInvocation {
  let cPath: string | undefined;
  let subcommand: string | null = null;
  let subArgs: string[] = [];

  const skipValueOptions = new Set([
    "-c",
    "--config-env",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--exec-path",
    "--super-prefix",
  ]);

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token === "-C") {
      cPath = args[i + 1];
      i++;
      continue;
    }
    if (token.startsWith("-C") && token.length > 2) {
      cPath = token.slice(2);
      continue;
    }
    if (skipValueOptions.has(token)) {
      i++;
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    subcommand = token;
    subArgs = args.slice(i + 1);
    break;
  }

  return { subcommand, args: subArgs, cPath, cwd };
}

function extractGitInvocationFromClause(tokens: string[], cwd: string): GitInvocation | null {
  const gitIndex = tokens.findIndex(isGitToken);
  if (gitIndex < 0) return null;
  return parseGitInvocation(tokens.slice(gitIndex + 1), cwd);
}

export function extractGitInvocations(command: string, cwd = "."): GitInvocation[] {
  const tokens = tokenizeShell(command);
  const invocations: GitInvocation[] = [];
  const cwdStack: string[] = [];
  let currentCwd = cwd;
  let clause: string[] = [];

  const flushClause = (separator: string | null) => {
    if (clause.length === 0) return;

    const invocation = extractGitInvocationFromClause(clause, currentCwd);
    if (invocation) invocations.push(invocation);

    const cdPath = extractCdPath(clause);
    if (cdPath && separator !== "|" && separator !== "&") {
      currentCwd = joinShellPath(currentCwd, cdPath);
    }

    clause = [];
  };

  for (const token of tokens) {
    if (isSeparator(token)) {
      flushClause(token);
      continue;
    }
    if (isSubshellBoundary(token)) {
      flushClause(null);
      if (token === "(") cwdStack.push(currentCwd);
      else currentCwd = cwdStack.pop() ?? currentCwd;
      continue;
    }
    clause.push(token);
  }

  flushClause(null);
  return invocations;
}

export function extractGitInvocation(command: string): GitInvocation | null {
  return extractGitInvocations(command)[0] ?? null;
}

function hasArg(args: string[], ...names: string[]): boolean {
  return args.some((arg) => names.includes(arg));
}

function branchIsReadOnly(args: string[]): boolean {
  if (args.length === 0) return true;
  const readOnlyFlags = new Set([
    "-a",
    "--all",
    "-r",
    "--remotes",
    "-v",
    "-vv",
    "--list",
    "--show-current",
    "--contains",
    "--merged",
    "--no-merged",
    "--points-at",
    "--format",
    "--sort",
    "--color",
    "--no-color",
  ]);
  return args.every((arg) => readOnlyFlags.has(arg) || arg.startsWith("--format=") || arg.startsWith("--sort=") || arg.startsWith("--color="));
}

export function classifyGitOperation(invocation: GitInvocation | null): OperationClassification {
  if (!invocation) return { kind: "read-only", reason: "no git invocation detected" };
  if (!invocation.subcommand) return { kind: "unknown", reason: "git invocation has no subcommand" };

  const subcommand = invocation.subcommand.toLowerCase();
  const args = invocation.args;

  if (ALWAYS_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return { kind: "read-only", reason: `git ${subcommand} is read-only allowlisted` };
  }
  if (subcommand === "worktree") {
    // Worktree subcommands mutate registrations, not the primary checkout's HEAD,
    // index, or tracked content. `worktree add` is also this rule's remediation,
    // so it must pass even when invoked from the shared primary checkout.
    return { kind: "read-only", reason: "git worktree is read-only allowlisted for primary checkout collision scope" };
  }
  if (subcommand === "pull") {
    if (hasArg(args, "--ff-only")) {
      return { kind: "read-only", reason: `git ${PULL_FF_ONLY_LABEL} is idempotent fast-forward sync — safe on shared primary` };
    }
    return { kind: "mutating", reason: "git pull mutates HEAD and may update tracked files" };
  }
  if (subcommand === "branch") {
    return branchIsReadOnly(args)
      ? { kind: "read-only", reason: "git branch list form is read-only allowlisted" }
      : { kind: "mutating", reason: "git branch non-list form mutates refs" };
  }
  if (subcommand === "remote") {
    return args.length === 0 || (args.length === 1 && (args[0] === "-v" || args[0] === "--verbose"))
      ? { kind: "read-only", reason: "git remote -v is read-only allowlisted" }
      : { kind: "mutating", reason: "git remote non-list form mutates repository config" };
  }
  if (subcommand === "config") {
    return hasArg(args, "--get")
      ? { kind: "read-only", reason: "git config --get is read-only allowlisted" }
      : { kind: "mutating", reason: "git config non-get form can mutate repository config" };
  }
  if (subcommand === "stash") {
    const action = args[0] ?? "push";
    if (action === "list" || action === "show") return { kind: "read-only", reason: `git stash ${action} is read-only` };
    if (action === "push" || action === "pop" || action === "apply") return { kind: "mutating", reason: `git stash ${action} mutates worktree or index state` };
    return { kind: "mutating", reason: "git stash non-list form mutates worktree or index state" };
  }
  if (subcommand === "tag") {
    if (hasArg(args, "-d", "--delete")) return { kind: "mutating", reason: "git tag -d mutates refs" };
    if (args.length === 0 || hasArg(args, "-l", "--list")) return { kind: "read-only", reason: "git tag list form is read-only" };
    return { kind: "mutating", reason: "git tag non-list form mutates refs" };
  }
  if (MUTATING_SUBCOMMANDS.includes(subcommand as (typeof MUTATING_SUBCOMMANDS)[number])) {
    if (subcommand === "restore" && hasArg(args, "--staged")) {
      return { kind: "mutating", reason: "git restore --staged mutates the index" };
    }
    if (subcommand === "checkout" && hasArg(args, "-b", "-B")) {
      return { kind: "mutating", reason: "git checkout -b mutates refs and worktree state" };
    }
    return { kind: "mutating", reason: `git ${subcommand} mutates repository, index, or worktree state` };
  }

  return { kind: "unknown", reason: `git ${subcommand} is an unrecognized subcommand - treated as unsafe (fail-closed) on shared primary checkouts` };
}

function messageForBlock(primaryRepo: string): string {
  const repoName = basename(primaryRepo);
  return (
    `WHAT: mutating git op against the SHARED primary checkout ${primaryRepo} - concurrent sessions collide here. ` +
    `HOW: Use a per-session worktree, never the shared primary. Create one:  git -C ${primaryRepo} worktree add /tmp/${repoName}-<task> -b <branch> origin/main ` +
    `- commit there, then publish with  git -C /tmp/${repoName}-<task> push origin HEAD:main  (fast-forwards main). See SDLC WORK-CLAIM INVARIANT.`
  );
}

function pass(target: string, reason: string): HandlerOutput {
  return { verdict: "PASS", target, reason, message: `PASS: ${reason}` };
}

function block(target: string, reason: string, primaryRepo: string): HandlerOutput {
  return { verdict: "BLOCK", target, reason, message: messageForBlock(primaryRepo) };
}

function normalizeInput(raw: HandlerInput): { command: string; cwd: string } {
  const directCommand = typeof raw.command === "string" ? raw.command : undefined;
  const directCwd = typeof raw.cwd === "string" ? raw.cwd : undefined;
  const toolInput = (raw.tool_input ?? raw.input ?? {}) as { command?: unknown; cwd?: unknown };
  const command = directCommand ?? (typeof toolInput.command === "string" ? toolInput.command : "");
  const cwd = directCwd ?? (typeof toolInput.cwd === "string" ? toolInput.cwd : "");
  return { command, cwd: cwd || process.cwd() };
}

export function processInput(raw: HandlerInput, options: ProcessOptions = {}): HandlerOutput {
  const { command, cwd } = normalizeInput(raw);
  const baseCwd = resolvePath(cwd, process.cwd(), options);

  if (!command.trim()) {
    const output = pass(baseCwd, "no command provided");
    log(output, options);
    return output;
  }

  const invocations = extractGitInvocations(command, baseCwd);
  if (invocations.length === 0) {
    const output = pass(baseCwd, "command is not a git invocation");
    log(output, options);
    return output;
  }

  const evaluated = invocations.map((invocation) => {
    const invocationCwd = resolvePath(invocation.cwd ?? baseCwd, baseCwd, options);
    const targetWorkdir = resolvePath(invocation.cPath ?? invocationCwd, invocationCwd, options);
    const targetTopLevel = (options.resolveGitToplevel ?? defaultResolveGitToplevel)(targetWorkdir);
    const target = targetTopLevel ? resolvePath(targetTopLevel, invocationCwd, options) : targetWorkdir;
    const classification = classifyGitOperation(invocation);
    return { classification, target };
  });

  if (invocations.length === 1 && evaluated[0].classification.kind === "read-only") {
    const output = pass(evaluated[0].target, evaluated[0].classification.reason);
    log(output, options);
    return output;
  }

  const sharedRepos = options.sharedRepos ?? readSharedReposFromManifest();
  const primaryRepos = sharedRepos.map((configured) => {
    const sharedRepo = resolvePath(configured, baseCwd, options);
    const primaryRaw = (options.resolvePrimaryWorktree ?? defaultResolvePrimaryWorktree)(sharedRepo) ?? sharedRepo;
    return resolvePath(primaryRaw, baseCwd, options);
  });

  for (const item of evaluated) {
    if (item.classification.kind === "read-only") continue;
    for (const primary of primaryRepos) {
      if (item.target === primary) {
        const output = block(item.target, item.classification.reason, primary);
        log(output, options);
        return output;
      }
    }
  }

  // XOS-492 DISCOVERY. The configured list above is an explicit override, kept for a repo
  // that has no worktrees yet. It is no longer the only way to be protected, because every
  // hand-written value it has ever held was wrong. The shipped default pointed at a
  // one-entry stub directory, and the other copy named a SUBDIRECTORY of a workspace repo
  // rather than the checkout itself — so the gate guarded a subdirectory while permitting
  // the repo root that nine worktrees shared. A shipped plugin cannot carry a correct
  // absolute path for someone else's machine anyway; it can ask git.
  //
  // A target is a shared primary iff its repo has more than one worktree AND the target IS
  // that repo's primary worktree. Read off item.target, which is the resolved `-C` target,
  // NOT the cwd: `git -C <primary> commit` from inside a worktree is the likeliest real
  // violation and a cwd-worded predicate permits it.
  //
  // The count is only computed when the target is itself a primary, so a linked-worktree
  // target costs no extra git call.
  let discoveredWorktrees: number | null = null;
  for (const item of evaluated) {
    if (item.classification.kind === "read-only") continue;
    const info = (options.readWorktrees ?? defaultReadWorktrees)(item.target);
    if (info === null) continue;
    const primary = resolvePath(info.primary, baseCwd, options);
    if (primary !== item.target) continue;
    if (info.count > 1) {
      const output = block(item.target, `${item.classification.reason} (shared primary discovered: ${info.count} worktrees)`, primary);
      log(output, options);
      return output;
    }
    discoveredWorktrees = info.count;
  }

  // When discovery ran and found nothing shared, say the measured number. An unprotected
  // state that reports WHY is a fact a reader can check; an empty designation list looks
  // identical to a working gate, which is the class this rule kept falling into.
  const discoverySuffix =
    discoveredWorktrees === null
      ? ""
      : ` (repo has ${discoveredWorktrees} worktree${discoveredWorktrees === 1 ? "" : "s"}; nothing is shared)`;

  const output =
    invocations.length === 1
      ? pass(evaluated[0].target, `${evaluated[0].classification.reason}, target is not a designated shared primary checkout${discoverySuffix}`)
      : pass(Array.from(new Set(evaluated.map((item) => item.target))).join(", "), `all ${invocations.length} git invocations passed`);
  log(output, options);
  return output;
}

function hookBlockOutput(output: HandlerOutput): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: output.message,
    },
    systemMessage: "Blocked shared-checkout mutation. Create a per-session checkout with git worktree add, then retry there.",
  };
}

function emit(output: HandlerOutput, mode: "direct" | "hook"): void {
  if (mode === "hook" && output.verdict === "BLOCK") {
    process.stdout.write(JSON.stringify(hookBlockOutput(output)) + "\n");
  } else {
    process.stdout.write(JSON.stringify(mode === "hook" ? {} : output) + "\n");
  }
  if (output.verdict === "BLOCK") process.stderr.write(output.message + "\n");
}

async function readInput(): Promise<{ raw: string; mode: "direct" | "hook" }> {
  const argVal = process.argv[2];
  if (argVal && argVal !== "-") return { raw: argVal, mode: "direct" };
  const stdin = process.stdin.isTTY ? "" : (await Bun.stdin.text()).trim();
  return { raw: stdin, mode: "hook" };
}

async function main(): Promise<void> {
  const { raw, mode } = await readInput();
  if (!raw) {
    const output = pass("", "no input provided");
    log(output, {});
    emit(output, mode);
    process.exit(0);
  }

  let input: HandlerInput;
  try {
    input = JSON.parse(raw) as HandlerInput;
  } catch (err) {
    const output: HandlerOutput = {
      verdict: "BLOCK",
      target: "",
      reason: "invalid-json",
      message: "WHAT: handler input is not valid JSON. HOW: pass JSON {command,cwd}; parser error: " + String(err),
    };
    log(output, {});
    emit(output, mode);
    process.exit(1);
  }

  const output = processInput(input);
  emit(output, mode);
  if (output.verdict !== "BLOCK") process.exit(0);
  // XOS-478: exit 1 is a NON-BLOCKING PreToolUse error — the host discards the stdout
  // deny JSON and runs the command anyway. Measured: this handler returned
  // verdict=BLOCK exit=1 and never refused anything. The two contracts proven to block
  // on a real machine are `deny JSON + exit 0` (cyborg preflight-cd-git-block.ts) and
  // `stderr + exit 2` (cyborg destructive-git-guard). emit() already wrote the deny
  // JSON, so hook mode takes the exit-0 route; a direct CLI caller still gets 1, which
  // is what scripts and tests expect.
  process.exit(mode === "hook" ? 0 : 1);
}

if (import.meta.main && process.argv[2] === "--report") {
  // SessionStart coverage report. Exits 0 even on failure: this runs at SessionStart, not
  // PreToolUse, so it cannot block anything either way -- but a non-zero SessionStart hook is
  // noise at the top of every session, and a report that cannot be produced is not a reason to
  // shout. The error text still goes to stdout so the failure is visible rather than silent.
  try {
    for (const line of coverageReport()) process.stdout.write(line + "\n");
  } catch (err) {
    process.stdout.write(`sdlc-worktree-isolation: coverage report failed: ${String(err)}\n`);
  }
  process.exit(0);
}

if (import.meta.main) {
  main().catch((err) => {
    const output: HandlerOutput = {
      verdict: "BLOCK",
      target: "",
      reason: "handler-crash",
      message: "WHAT: sdlc-worktree-isolation crashed before it could enforce worktree isolation. HOW: fix this handler/runtime error before running shared-repo git mutations: " + String(err),
    };
    log(output, {});
    emit(output, "direct");
    process.exit(1);
  });
}

export const __sourceCheck = { stripComments, parsePrimaryWorktree };
