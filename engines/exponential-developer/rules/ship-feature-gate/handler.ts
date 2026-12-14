#!/usr/bin/env bun
/**
 * handler.ts - ship-feature-gate enforcement.
 *
 * Blocks high-signal shipping commands unless a fresh /ship-feature active-run
 * marker exists at ~/.ship-feature/active/<session>.json. This forces code
 * shipping through the Agentic SDLC pipeline instead of ad-hoc PR/deploy paths.
 *
 * Direct input:
 *   { "command": "gh pr create --fill", "cwd": "/tmp" }
 *
 * PreToolUse input:
 *   { "tool_name": "Bash", "tool_input": { "command": "..." }, "cwd": "..." }
 *
 * Exit:
 *   0 PASS
 *   1 BLOCK
 *
 * Unexpected handler crashes fail open: log + allow.
 */

import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from "fs";
import { homedir } from "os";
import { basename, join, resolve } from "path";

export const SLUG = "ship-feature-gate";
export const ACTIVE_TTL_MS = 4 * 60 * 60 * 1000;
export const JUDGE_RECEIPT_MARKER = "ship-feature-judge-receipt:v1";
export const JUDGE_RECEIPT_BLOCK_PATTERN = new RegExp(
  `(?:^|\\r?\\n)<!-- ${JUDGE_RECEIPT_MARKER} -->\\r?\\n` +
    `## 🧪 Cross-family judge receipt\\r?\\n` +
    `- verdict: (GREEN|RED)\\r?\\n` +
    `- families: ([A-Za-z0-9._/-]+(?:, *[A-Za-z0-9._/-]+)*)\\r?\\n` +
    `- cross_family: (.+)\\r?\\n` +
    `- flags: \\d+ — .+\\r?\\n` +
    `- escalated: (yes|no)\\r?\\n` +
    `- ts: (\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2}))` +
    `(?:\\r?\\n- artifact:([^\\r\\n]*))?(?=\\r?\\n|$)`,
  "m"
);

const LOG_PATH = join(homedir(), ".cyborg-enforcement-log.jsonl");
const BLOCK_MESSAGE =
  "WHAT: shipping op outside a /ship-feature run. HOW: route through the ship-feature skill (Stage 0 claims the ticket + writes the active marker), then build→judge→ship.";
const MERGE_RECEIPT_BLOCK_MESSAGE =
  "WHAT: merge blocked — PR carries no cross-family judge receipt (XOS-138; the judge gate was skipped). HOW: run /ship-feature Stage 6 (judge-panel) and embed the `ship-feature-judge-receipt:v1` block in the PR body, then merge.";
const GH_FETCH_TIMEOUT_MS = 5_000;
const GH_OPTIONS_WITH_VALUE = new Set(["--repo", "-R", "--hostname"]);
const GH_PR_MERGE_OPTIONS_WITH_VALUE = new Set([
  ...GH_OPTIONS_WITH_VALUE,
  "--author-email",
  "--body",
  "-b",
  "--match-head-commit",
  "--subject",
  "-t",
]);

type Verdict = "PASS" | "BLOCK";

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

export interface FetchPrBodyArgs {
  prArg: string | null;
  repo: string | null;
  cwd: string;
}

export interface ProcessOptions {
  homeDir?: string;
  activeDir?: string;
  logPath?: string;
  now?: Date;
  env?: Record<string, string | undefined>;
  fetchPrBody?: (args: FetchPrBodyArgs) => string | null;
}

type CommandKind = "none" | "shipping" | "merge";

interface ShippingMatch {
  kind: CommandKind;
  shipping: boolean;
  reason: string;
  target: string;
  prArg?: string | null;
  repo?: string | null;
}

interface GitInvocation {
  subcommand: string | null;
  args: string[];
}

function isoNow(now = new Date()): string {
  return now.toISOString().replace(/\.\d+Z$/, "Z");
}

function log(output: HandlerOutput, options: ProcessOptions, extra: Record<string, unknown> = {}): void {
  const path = options.logPath ?? LOG_PATH;
  const rec = {
    ts: isoNow(options.now),
    slug: SLUG,
    rule_slug: SLUG,
    verdict: output.verdict,
    target: output.target,
    reason: output.reason,
    ...extra,
  };
  try {
    appendFileSync(path, JSON.stringify(rec) + "\n");
  } catch {
    /* telemetry must not mask the enforcement verdict */
  }
}

function normalizeInput(raw: HandlerInput): { command: string; cwd: string } {
  const toolInput = (raw.tool_input ?? raw.input ?? {}) as { command?: unknown; cwd?: unknown };
  const command = typeof raw.command === "string" ? raw.command : typeof toolInput.command === "string" ? toolInput.command : "";
  const cwd = typeof raw.cwd === "string" ? raw.cwd : typeof toolInput.cwd === "string" ? toolInput.cwd : process.cwd();
  return { command, cwd: cwd || process.cwd() };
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
  return token === "&&" || token === "||" || token === "|" || token === ";" || token === "&" || token === "(" || token === ")";
}

function commandClauses(tokens: string[]): string[][] {
  const clauses: string[][] = [];
  let clause: string[] = [];
  const flush = () => {
    if (clause.length > 0) clauses.push(clause);
    clause = [];
  };
  for (const token of tokens) {
    if (isSeparator(token)) {
      flush();
      continue;
    }
    clause.push(token);
  }
  flush();
  return clauses;
}

function isEnvAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=.*/.test(token);
}

function executableIndex(clause: string[]): number {
  let i = 0;
  while (i < clause.length && isEnvAssignment(clause[i])) i++;
  if (clause[i] === "command" || clause[i] === "builtin") i++;
  if (clause[i] === "sudo") {
    i++;
    while (i < clause.length && clause[i].startsWith("-")) i++;
  }
  if (clause[i] === "env") {
    i++;
    while (i < clause.length && (isEnvAssignment(clause[i]) || clause[i].startsWith("-"))) i++;
  }
  return i;
}

function isShipCommandName(command: string): boolean {
  return /^ship-[A-Za-z0-9_.-]+$/.test(command);
}

function runnerShips(command: string, args: string[]): boolean {
  if (!["bun", "npm", "pnpm", "yarn"].includes(command)) return false;
  const runIndex = args.findIndex((arg) => arg === "run");
  if (runIndex < 0) return false;
  return isShipCommandName(args[runIndex + 1] ?? "");
}

function skipOption(args: string[], index: number, optionsWithValue: Set<string>): number {
  const arg = args[index];
  if (optionsWithValue.has(arg)) return index + 2;
  return index + 1;
}

function parseGitInvocation(args: string[]): GitInvocation {
  const optionsWithValue = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
  for (let i = 0; i < args.length; ) {
    const token = args[i];
    if (token === "--") {
      i++;
      if (i < args.length) return { subcommand: args[i], args: args.slice(i + 1) };
      break;
    }
    if (token.startsWith("-")) {
      i = skipOption(args, i, optionsWithValue);
      continue;
    }
    return { subcommand: token, args: args.slice(i + 1) };
  }
  return { subcommand: null, args: [] };
}

function pushPositionals(args: string[]): string[] {
  const optionsWithValue = new Set(["--receive-pack", "--exec", "--push-option", "-o"]);
  const positional: string[] = [];
  for (let i = 0; i < args.length; ) {
    const token = args[i];
    if (token === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("-")) {
      i = skipOption(args, i, optionsWithValue);
      continue;
    }
    positional.push(token);
    i++;
  }
  return positional;
}

function isMainRefspec(refspec: string): boolean {
  if (refspec === "main" || refspec === "refs/heads/main") return true;
  const parts = refspec.split(":");
  if (parts.length < 2) return false;
  const destination = parts[parts.length - 1];
  return destination === "main" || destination === "refs/heads/main";
}

function isMainPush(args: string[]): boolean {
  const positional = pushPositionals(args);
  if (positional.length < 2) return false;
  return positional.slice(1).some(isMainRefspec);
}

function ghCommandTail(args: string[]): { group: string | null; subcommand: string | null; tail: string[] } {
  const commands: string[] = [];
  for (let i = 0; i < args.length; ) {
    const token = args[i];
    if (token.startsWith("-")) {
      i = skipOption(args, i, GH_OPTIONS_WITH_VALUE);
      continue;
    }
    commands.push(token);
    i++;
    if (commands.length === 2) {
      return { group: commands[0] ?? null, subcommand: commands[1] ?? null, tail: args.slice(i) };
    }
  }
  return { group: commands[0] ?? null, subcommand: commands[1] ?? null, tail: [] };
}

function optionValue(args: string[], names: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (names.includes(token)) return args[i + 1] ?? null;
    for (const name of names) {
      if (token.startsWith(name + "=")) return token.slice(name.length + 1) || null;
    }
  }
  return null;
}

function mergePrArg(tail: string[]): string | null {
  for (let i = 0; i < tail.length; ) {
    const token = tail[i];
    if (token === "--") return tail[i + 1] ?? null;
    if (token.startsWith("-")) {
      i = skipOption(tail, i, GH_PR_MERGE_OPTIONS_WITH_VALUE);
      continue;
    }
    return token;
  }
  return null;
}

function ghPrMergeTarget(args: string[]): { prArg: string | null; repo: string | null } {
  const parsed = ghCommandTail(args);
  return {
    prArg: mergePrArg(parsed.tail),
    repo: optionValue(args, ["--repo", "-R"]),
  };
}

function firstNonFlag(args: string[]): string | null {
  for (const arg of args) {
    if (!arg.startsWith("-")) return arg;
  }
  return null;
}

export function classifyShippingCommand(command: string, cwd: string): ShippingMatch {
  const clauses = commandClauses(tokenizeShell(command));
  for (const clause of clauses) {
    const execIndex = executableIndex(clause);
    if (execIndex >= clause.length) continue;
    const exec = basename(clause[execIndex]);
    const args = clause.slice(execIndex + 1);

    if (isShipCommandName(exec)) {
      return { kind: "shipping", shipping: true, target: cwd, reason: "ship-* command " + exec };
    }
    if (runnerShips(exec, args)) {
      return { kind: "shipping", shipping: true, target: cwd, reason: exec + " run " + args[args.findIndex((arg) => arg === "run") + 1] };
    }
    if (exec === "gh") {
      const { group, subcommand } = ghCommandTail(args);
      if (group === "pr" && subcommand === "create") {
        return { kind: "shipping", shipping: true, target: cwd, reason: "gh pr create" };
      }
      if (group === "pr" && subcommand === "merge") {
        const target = ghPrMergeTarget(args);
        return { kind: "merge", shipping: true, target: cwd, reason: "gh pr merge", ...target };
      }
    }
    if (exec === "git") {
      const invocation = parseGitInvocation(args);
      if (invocation.subcommand === "push" && isMainPush(invocation.args)) {
        return { kind: "shipping", shipping: true, target: cwd, reason: "git push to main" };
      }
    }
    if (exec === "railway" && firstNonFlag(args) === "up") {
      return { kind: "shipping", shipping: true, target: cwd, reason: "railway up" };
    }
  }
  return { kind: "none", shipping: false, target: cwd, reason: "not a shipping-class command" };
}

function activeMarkerDir(options: ProcessOptions): string {
  return options.activeDir ?? join(options.homeDir ?? homedir(), ".ship-feature", "active");
}

const HEARTBEAT_FIELDS = ["heartbeat", "heartbeat_at", "heartbeatAt", "last_heartbeat", "lastHeartbeat"] as const;

/**
 * The marker's LIVENESS timestamp -- heartbeat if present, else `started`, else file mtime.
 *
 * XOS-364: this read `started` only, so a run went stale ACTIVE_TTL_MS after being CLAIMED
 * rather than after its last sign of life. Since `hasFreshActiveMarker()` gates the gate's
 * only allow-path (`fresh -> PASS, else BLOCK`), that silently blocked shipping-class
 * commands inside live runs: measured 2026-12-12, 0 of 55 markers on one machine were fresh
 * and a human had been hand-authoring marker JSON to get past it.
 *
 * Markers predating the change carry no heartbeat and resolve through `started`, unchanged.
 */
function markerFreshnessMs(path: string): number | null {
  let statTime: number | null = null;
  try {
    statTime = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    for (const field of HEARTBEAT_FIELDS) {
      const raw = parsed[field];
      if (typeof raw === "string") {
        const ms = Date.parse(raw);
        if (Number.isFinite(ms)) return ms;
      }
    }
    if (typeof parsed.started === "string") {
      const startedMs = Date.parse(parsed.started);
      if (Number.isFinite(startedMs)) return startedMs;
    }
    return statTime;
  } catch {
    return null;
  }
}

export function hasFreshActiveMarker(options: ProcessOptions = {}): boolean {
  const dir = activeMarkerDir(options);
  if (!existsSync(dir)) return false;
  const nowMs = (options.now ?? new Date()).getTime();
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".json")) continue;
    const freshnessMs = markerFreshnessMs(join(dir, entry));
    if (freshnessMs === null) continue;
    if (nowMs - freshnessMs < ACTIVE_TTL_MS) return true;
  }
  return false;
}

function pass(target: string, reason: string): HandlerOutput {
  return { verdict: "PASS", target, reason, message: "PASS: " + reason };
}

function block(target: string, reason: string): HandlerOutput {
  return { verdict: "BLOCK", target, reason, message: BLOCK_MESSAGE };
}

function blockMerge(target: string, reason: string, message = MERGE_RECEIPT_BLOCK_MESSAGE): HandlerOutput {
  return { verdict: "BLOCK", target, reason, message };
}

function decodePipe(pipe: Uint8Array | ArrayBuffer | undefined): string {
  if (!pipe) return "";
  return new TextDecoder().decode(pipe);
}

function defaultFetchPrBody(args: FetchPrBodyArgs): string | null {
  const ghArgs = ["pr", "view"];
  if (args.prArg) ghArgs.push(args.prArg);
  if (args.repo) ghArgs.push("--repo", args.repo);
  ghArgs.push("--json", "body", "-q", ".body");

  const result = Bun.spawnSync(["gh", ...ghArgs], {
    cwd: args.cwd,
    stdout: "pipe",
    stderr: "pipe",
    timeout: GH_FETCH_TIMEOUT_MS,
  });

  if (result.exitCode !== 0) return null;
  return decodePipe(result.stdout);
}

export interface JudgeReceipt {
  verdict: "GREEN" | "RED";
  ts: string;
  degraded: boolean | null;
  artifactSha256: string | null;
  conflict?: { sawRed: boolean; sawDegraded: boolean };
  staleMalformed?: number;
}

export interface MalformedJudgeReceipt {
  malformed: { field: string; line: number; message: string };
  verdict?: never;
  ts?: never;
  degraded?: never;
  artifactSha256?: never;
  conflict?: never;
}

// Only for clock skew between the judge host and gate host.
export const JUDGE_RECEIPT_FUTURE_SKEW_MS = 5 * 60 * 1000;

function outsideFences(body: string): string {
  // Only fenced blocks are excluded; comments and inline code remain literal.
  let fence: string | null = null;
  return body.split("\n").map(line => {
    let start = 0;
    while (start < 4 && line[start] === " ") start++;
    const char = line[start];
    if (start <= 3 && (char === "`" || char === "~")) {
      let end = start;
      while (line[end] === char) end++;
      const run = end - start;
      const tail = line.slice(end);
      if (fence) {
        if (char === fence[0] && run >= fence.length && /^[ \t]*$/.test(tail)) fence = null;
        return "";
      }
      if (run >= 3 && (char !== "`" || !tail.includes("`"))) {
        fence = line.slice(start, end);
        return "";
      }
    }
    return fence ? "" : line;
  }).join("\n");
}

function isDegraded(health: string): boolean {
  // Losing a DEGRADED receipt is dangerous: this signal triggers human-merge.
  const normalized = health.replaceAll("⚠\uFE0F", "⚠").replaceAll(" lanes down (", " lane down (");
  const prefix = "⚠ DEGRADED — ";
  if (!normalized.startsWith(prefix)) return false;
  const divider = normalized.indexOf(" lane down (", prefix.length);
  if (divider <= prefix.length) return false;
  const reasonStart = divider + " lane down (".length;
  let depth = 1;
  let close = reasonStart;
  for (; close < normalized.length; close++) {
    if (normalized[close] === "(") depth++;
    else if (normalized[close] === ")" && --depth === 0) break;
  }
  if (depth !== 0 || close <= reasonStart) return false;
  const suffix = normalized.slice(close + 1);
  return suffix === "" || (suffix.startsWith("; ") && suffix.length > 2);
}

function timestampKey(ts: string, now: Date): { seconds: number; fraction: string } | null {
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(ts);
  if (!parts) return null;
  const [, calendar, fraction = "", zone] = parts;
  const local = Date.parse(calendar + "Z");
  // Round-trip wall-clock components BEFORE applying the timezone offset. Date.parse
  // otherwise silently normalizes impossible dates (e.g. February 30 or hour 24).
  if (!Number.isFinite(local) || new Date(local).toISOString().slice(0, 19) !== calendar) return null;
  const hours = zone === "Z" ? 0 : Number(zone.slice(1, 3));
  const minutes = zone === "Z" ? 0 : Number(zone.slice(4, 6));
  if (hours > 23 || minutes > 59) return null;
  const offset = (hours * 60 + minutes) * 60 * (zone[0] === "-" ? -1 : 1);
  const seconds = local / 1000 - offset;
  const limit = now.getTime() + JUDGE_RECEIPT_FUTURE_SKEW_MS;
  const limitSeconds = Math.floor(limit / 1000);
  const limitFraction = String(limit % 1000).padStart(3, "0");
  const width = Math.max(fraction.length, 3);
  if (seconds > limitSeconds || (seconds === limitSeconds && fraction.padEnd(width, "0") > limitFraction.padEnd(width, "0"))) return null;
  return { seconds, fraction };
}

type ReceiptOrderKey = NonNullable<ReturnType<typeof timestampKey>> & { block: number };

// Positive means a outranks b. Selection and malformed staleness MUST use this
// same ordering function: these comparisons must never diverge again.
function compareReceiptOrder(a: ReceiptOrderKey, b: ReceiptOrderKey, now: Date): number {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const nowFraction = String(now.getTime() % 1000).padStart(3, "0");
  const future = (k: ReceiptOrderKey) => k.seconds > nowSeconds ||
    (k.seconds === nowSeconds && k.fraction.padEnd(Math.max(3, k.fraction.length), "0") > nowFraction.padEnd(Math.max(3, k.fraction.length), "0"));
  if (future(a) !== future(b)) return future(a) ? -1 : 1;
  if (a.seconds !== b.seconds) return a.seconds - b.seconds;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const af = a.fraction.padEnd(width, "0"), bf = b.fraction.padEnd(width, "0");
  return af === bf ? a.block - b.block : af > bf ? 1 : -1;
}

/**
 * XOS-453. Returns the AUTHORITATIVE judge receipt in a PR body, or null if the body
 * carries no live marker. Marked but unreadable blocks return a malformed diagnostic,
 * unless strictly lower in authority (and not equal-timestamp) than the best valid
 * receipt; stale malformed blocks are counted.
 *
 * What this replaced: `body.includes(MARKER) && JUDGE_VERDICT_LINE_PATTERN.test(body)`.
 * Both halves were unanchored, so the marker and the verdict line did not have to be in
 * the same block or anywhere near each other — a body carrying the HTML comment plus the
 * words "- verdict: GREEN" in unrelated prose satisfied the gate that exists to prove a
 * cross-family judge ran. JUDGE_RECEIPT_BLOCK_PATTERN, the strict check, sat twelve lines
 * above and was called only by tests. The handler had its own third copy of the loose
 * check inlined, which is the one that actually ran.
 *
 * Authoritative = non-future before future, then newest `ts` within each group. Stage 5.7 is a rerun stage,
 * so a PR legitimately accumulates receipts; under first-match a stale GREEN satisfied the
 * gate for a run that ended RED. Ties break to the later block.
 */
export function readJudgeReceipt(body: string, now = new Date()): JudgeReceipt | MalformedJudgeReceipt | null {
  // Normalize ONCE so Markdown visibility and receipt matching share line boundaries.
  const visible = outsideFences(body.replace(/\r\n?/g, "\n"));
  const lines = visible.split("\n").map(line => line.trimEnd());
  let best: JudgeReceipt | null = null;
  let bestKey: ReceiptOrderKey | null = null;
  const malformedBlocks: { receipt: MalformedJudgeReceipt; key: ReceiptOrderKey | null }[] = [];
  let sawRed = false;
  let sawDegraded = false;
  const marker = `<!-- ${JUDGE_RECEIPT_MARKER} -->`;
  const fields = ["marker", "heading", "verdict", "families", "cross_family", "flags", "escalated", "ts"];
  const shapes = [
    /^<!-- ship-feature-judge-receipt:v1 -->$/,
    /^## 🧪 Cross-family judge receipt$/,
    /^- verdict: (GREEN|RED)$/,
    /^- families: [A-Za-z0-9._/-]+(?:, *[A-Za-z0-9._/-]+)*$/,
    /^- cross_family: .+$/,
    /^- flags: \d+ — .+$/,
    /^- escalated: (yes|no)$/,
    /^- ts: .+$/,
  ];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes(marker)) continue;
    // A line that merely MENTIONS the marker — in prose, in inline code, in a blockquote, or
    // with any other text on it — is not a receipt attempt. Treating every such line as one
    // made any PR that documents the token block ITSELF, including this change's own PR body:
    // the mention produced a malformed block with no `- ts:` in its window, which is
    // unorderable, which fails closed, which hard-blocked the valid receipt below it.
    //
    // An attempt is the marker alone on its line (lines are already trimEnd'd, so trailing
    // whitespace is tolerated; leading whitespace is NOT, because an indented marker is a code
    // block or quote) followed by the receipt heading or a verdict line inside the block
    // window. Anything else is ignored outright: no malformed diagnostic, no staleMalformed
    // count. The round-2 protection is unaffected — a genuine attempt that fails to parse and
    // is newer-or-equal or unorderable still fails closed.
    // The discriminator is whether a receipt ATTEMPT follows, bounded at the next marker so
    // the check cannot borrow the next receipt's lines — the same boundary `malformed()` uses
    // for timestamps. A mention followed by a blank line and then a real receipt must not
    // read as an attempt just because that real receipt has a verdict line.
    //
    // Deliberately NOT keyed on the marker being alone on its line: a mangled marker line
    // like "extra <!-- ... -->" followed by a real heading IS an attempt, and skipping it
    // would let a broken RED vanish behind an older GREEN — the round-2 defect.
    const bound = Math.min(i + 9, lines.length);
    const following: string[] = [];
    for (let j = i + 1; j < bound; j++) {
      if (lines[j].includes(marker)) break;
      following.push(lines[j]);
    }
    // Allow up to three leading spaces, the same allowance the fence rule uses and what
    // Markdown itself permits before a construct stops being that construct. Without it an
    // indented genuine receipt (pasted under a list item, say) is SILENTLY skipped rather
    // than diagnosed, which is the vanishing-RED failure in a narrower disguise.
    // Only the first two positions, not "any of the next 8 lines": a receipt is marker,
    // heading, verdict in that order, so an attempt shows the heading at [0] (or, with the
    // heading mangled, a verdict at [0] or [1]). Scanning all eight let an ordinary prose
    // bullet reading "- verdict: ..." several lines below a mention count as an attempt.
    const undent = (line: string): string => line.replace(/^ {1,3}/, "");
    const looksLikeAttempt =
      shapes[1].test(undent(following[0] ?? "")) ||
      undent(following[0] ?? "").startsWith("- verdict: ") ||
      undent(following[1] ?? "").startsWith("- verdict: ");
    if (!looksLikeAttempt) continue;
    const malformed = (field: string, offset: number, detail: string): void => {
      // Read ts independently of schema validity (including legacy six-line blocks).
      // Never borrow a timestamp from the next receipt or beyond this receipt's span.
      const timestamps: string[] = [];
      for (let j = i + 1; j < Math.min(i + 9, lines.length); j++) {
        if (lines[j].includes(marker)) break;
        // Must undent exactly as attempt detection does. Applying the allowance in one place
        // and not the other made an indented receipt DETECTED but unorderable, so an older
        // indented receipt blocked instead of being stale — a false positive created by
        // half-applying the fix.
        const line = lines[j].replace(/^ {1,3}/, "");
        if (line.startsWith("- ts: ")) timestamps.push(line.slice(6));
      }
      const tsKey = timestamps.length === 1 ? timestampKey(timestamps[0], now) : null;
      malformedBlocks.push({
        receipt: { malformed: { field, line: i + offset + 1, message: `${field} at line ${i + offset + 1}: ${detail}` } },
        key: tsKey ? { ...tsKey, block: i } : null,
      });
    };
    const block = lines.slice(i, i + 9).join("\n");
    const match = JUDGE_RECEIPT_BLOCK_PATTERN.exec(block);
    if (!match || match.index !== 0) {
      const bad = shapes.findIndex((shape, offset) => !shape.test(lines[i + offset] ?? ""));
      malformed(fields[bad < 0 ? 7 : bad], bad < 0 ? 7 : bad, "invalid or missing receipt line");
      continue;
    }
    const [, verdict, families, health, , ts, artifact] = match;
    const intact = /^intact \((\d+) distinct(?: families)?\)$/.exec(health);
    let degraded: boolean | null;
    if (intact) {
      const count = new Set(families.split(",").map(f => f.trim().toLowerCase())).size;
      if (Number(intact[1]) < 2 || Number(intact[1]) !== count) {
        malformed("cross_family", 4, `intact requires at least two distinct families and a count equal to ${count}; a one-family review is by definition degraded`);
        continue;
      }
      degraded = false;
    } else if (isDegraded(health)) degraded = true;
    else if (/^unknown \(judge <\s?4\.35\.0(?: — upgrade to surface degradation)?\)$/.test(health)) degraded = null;
    else {
      malformed("cross_family", 4, "unrecognized health syntax");
      continue;
    }
    if (artifact !== undefined && !/^ sha256:[a-fA-F0-9]{64}$/.test(artifact)) {
      malformed("artifact", 8, "expected sha256 plus 64 hex digits");
      continue;
    }
    const key = timestampKey(ts, now);
    if (!key) {
      malformed("ts", 7, "invalid calendar/offset or more than 5 minutes ahead of gate clock");
      continue;
    }
    sawRed ||= verdict === "RED";
    sawDegraded ||= degraded === true;
    const orderKey = { ...key, block: i };
    if (!bestKey || compareReceiptOrder(orderKey, bestKey, now) > 0) {
      bestKey = orderKey;
      best = { verdict: verdict as "GREEN" | "RED", ts, degraded, artifactSha256: artifact?.slice(8) ?? null };
    }
  }
  for (const { receipt, key } of malformedBlocks) {
    // An unorderable block is potentially authoritative: the alternative is
    // discarding evidence we failed to read. Equal timestamps also fail closed.
    if (!key || !bestKey) return receipt;
    // Equal timestamps remain fail-closed regardless of document order (round 3).
    // Comparing with the same block index conservatively removes only that tie-break.
    if (compareReceiptOrder(key, bestKey, now) >= 0 ||
        compareReceiptOrder({ ...key, block: bestKey.block }, bestKey, now) === 0)
      return receipt;
  }
  if (best && malformedBlocks.length) best.staleMalformed = malformedBlocks.length;
  if (best && (sawRed || sawDegraded))
    best.conflict = { sawRed, sawDegraded };
  return best;
}

export function hasJudgeReceipt(body: string): boolean {
  const receipt = readJudgeReceipt(body);
  return receipt !== null && !("malformed" in receipt);
}

function mergeReceiptWarning(match: ShippingMatch, options: ProcessOptions, err?: unknown): HandlerOutput {
  const output = pass(match.target, "WARNING: gh pr merge receipt fetch failed; fail-open for XOS-138: " + match.reason);
  log(output, options, {
    shipping_reason: match.reason,
    merge_receipt_gate: true,
    warning: "WARNING: XOS-138 gh pr view failed; merge allowed fail-open",
    fail_open: true,
    pr_arg: match.prArg ?? null,
    repo: match.repo ?? null,
    error: err === undefined ? undefined : String(err instanceof Error ? err.message : err),
  });
  return output;
}

function processMergeReceiptGate(match: ShippingMatch, options: ProcessOptions): HandlerOutput {
  const fetchPrBody = options.fetchPrBody ?? defaultFetchPrBody;
  let body: string | null;
  try {
    body = fetchPrBody({ prArg: match.prArg ?? null, repo: match.repo ?? null, cwd: match.target });
  } catch (err) {
    return mergeReceiptWarning(match, options, err);
  }

  if (body === null) return mergeReceiptWarning(match, options);

  const markerPresent = body.includes(JUDGE_RECEIPT_MARKER);
  const receipt = readJudgeReceipt(body);

  if (receipt && !("malformed" in receipt)) {
    // RED passes deliberately. The merge-gating doctrine auto-applies the `human-merge`
    // label on judge RED, so RED is routed to a human rather than hard-blocked here — and
    // that human merges with the same `gh pr merge` this gate intercepts, so blocking RED
    // would block the very path the doctrine prescribes. What this gate CANNOT yet see is
    // whether the routing actually happened (it fetches the body, not the labels), so a
    // RED verdict is recorded loudly instead. Tracked in XOS-471.
    const suffix =
      receipt.verdict === "RED"
        ? " (verdict RED — doctrine routes RED to human-merge; this gate records it but does not enforce that routing)"
        : " (verdict GREEN)";
    const conflict = receipt.conflict ? `; CONFLICT: receipt history includes RED=${receipt.conflict.sawRed}, degraded=${receipt.conflict.sawDegraded}; non-future-first selection unchanged` : "";
    const stale = receipt.staleMalformed ? `; ${receipt.staleMalformed} stale malformed receipt(s) ignored` : "";
    const output = pass(match.target, "gh pr merge allowed by cross-family judge receipt" + suffix + conflict + stale);
    log(output, options, {
      shipping_reason: match.reason,
      merge_receipt_gate: true,
      receipt_marker: true,
      receipt_verdict: true,
      receipt_verdict_value: receipt.verdict,
      receipt_ts: receipt.ts,
      receipt_conflict: receipt.conflict,
      receipt_stale_malformed: receipt.staleMalformed,
      receipt_degraded: receipt.degraded,
      receipt_artifact_sha256: receipt.artifactSha256,
      pr_arg: match.prArg ?? null,
      repo: match.repo ?? null,
    });
    return output;
  }

  // A present-but-malformed receipt has a different remedy than a missing one, so it gets
  // its own HOW: repair the block; its presence does not establish execution.
  const message = markerPresent
    ? "WHAT: merge blocked — the PR body carries the `ship-feature-judge-receipt:v1` marker but no well-formed receipt block. A well-formed block is not proof a judge ran either — it is self-attested and unbound (XOS-474); this gate only checks that the block is well-formed, internally consistent, and stamped with a valid calendar time no more than 5 minutes ahead of the gate clock — there is no age floor, so an old timestamp passes. HOW: the block must be the marker, then `## 🧪 Cross-family judge receipt`, then `- verdict:`/`- families:`/`- cross_family:`/`- flags:`/`- escalated:`/`- ts:` on consecutive lines in that order. The cross_family line is required; its shape and intact count must agree with families. Timestamps must be valid and within 5 minutes future skew; optional artifact must be sha256 plus 64 hex digits. Receipts inside code fences are excluded on a best-effort basis — reliable for an ordinary fenced quote, defeatable by an unbalanced fence delimiter elsewhere in the body (XOS-474 binding is the real protection). Re-run /ship-feature Stage 6 (judge-panel) and paste its block verbatim rather than editing one by hand."
    : MERGE_RECEIPT_BLOCK_MESSAGE;
  const output = blockMerge(match.target, "gh pr merge blocked by missing cross-family judge receipt", message + (receipt && "malformed" in receipt ? ` Parse failure: ${receipt.malformed.message}.` : ""));
  log(output, options, {
    shipping_reason: match.reason,
    merge_receipt_gate: true,
    receipt_error: receipt && "malformed" in receipt ? receipt.malformed : undefined,
    receipt_marker: markerPresent,
    receipt_verdict: false,
    receipt_block_malformed: markerPresent,
    pr_arg: match.prArg ?? null,
    repo: match.repo ?? null,
  });
  return output;
}

function processInputUnsafe(raw: HandlerInput, options: ProcessOptions): HandlerOutput {
  const env = options.env ?? process.env;
  const { command, cwd } = normalizeInput(raw);
  const target = resolve(cwd || process.cwd());

  if (env["SHIP_FEATURE_GATE_OFF"] === "1") {
    const output = pass(target, "SHIP_FEATURE_GATE_OFF=1; emergency bypass enabled");
    log(output, options, { bypass: true });
    return output;
  }

  if (!command.trim()) {
    const output = pass(target, "no command provided");
    log(output, options);
    return output;
  }

  const match = classifyShippingCommand(command, target);
  if (!match.shipping) {
    const output = pass(match.target, match.reason);
    log(output, options);
    return output;
  }

  if (match.kind === "merge") {
    return processMergeReceiptGate(match, options);
  }

  if (hasFreshActiveMarker(options)) {
    const output = pass(match.target, "shipping-class command allowed by fresh /ship-feature active marker: " + match.reason);
    log(output, options, { shipping_reason: match.reason, active_marker: true });
    return output;
  }

  const output = block(match.target, "shipping op outside a /ship-feature run: " + match.reason);
  log(output, options, { shipping_reason: match.reason, active_marker: false });
  return output;
}

export function processInput(raw: HandlerInput, options: ProcessOptions = {}): HandlerOutput {
  try {
    return processInputUnsafe(raw, options);
  } catch (err) {
    const target = typeof raw.cwd === "string" ? raw.cwd : process.cwd();
    const output = pass(resolve(target), "ship-feature-gate crashed; fail-open: " + String(err instanceof Error ? err.message : err));
    log(output, options, { fail_open: true, error: String(err instanceof Error ? err.message : err) });
    return output;
  }
}

function hookBlockOutput(output: HandlerOutput): Record<string, unknown> {
  return {
    ...output,
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: output.message,
    },
    decision: "block",
    type: "error",
  };
}

function emit(output: HandlerOutput, mode: "direct" | "hook"): void {
  if (mode === "hook" && output.verdict === "BLOCK") {
    process.stdout.write(JSON.stringify(hookBlockOutput(output)) + "\n");
  } else {
    process.stdout.write(JSON.stringify(output) + "\n");
  }
  if (output.verdict === "BLOCK") process.stderr.write(output.message + "\n");
}

async function readInput(): Promise<{ raw: string; mode: "direct" | "hook" }> {
  const argVal = process.argv[2];
  if (argVal && argVal !== "-") return { raw: argVal, mode: "direct" };
  const stdin = process.stdin.isTTY ? "" : (await Bun.stdin.text()).trim();
  return { raw: stdin, mode: "hook" };
}

export async function runCli(): Promise<void> {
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
    const output = pass("", "invalid JSON; fail-open: " + String(err));
    log(output, {}, { fail_open: true });
    emit(output, mode);
    process.exit(0);
  }

  const output = processInput(input);
  emit(output, mode);
  // XOS-478 contract, mirrored from sdlc-worktree-isolation (the one wired gate that has
  // it). `exit 1` is a NON-BLOCKING PreToolUse error: the host discards the stdout deny
  // JSON and runs the tool anyway. emit() has already written that JSON, so hook mode must
  // exit 0 for the deny to be honoured. A direct CLI caller still gets 1, which is what
  // scripts and tests expect.
  //
  // This gate is deliberately unwired today (hooks/wire-coverage.json), so the change has
  // no behavioural effect right now. That is exactly why it is worth fixing now rather than
  // later: whoever wires it would otherwise get a gate that reports BLOCK and refuses
  // nothing, which is the failure mode that hid this for three gates at once.
  if (output.verdict !== "BLOCK") process.exit(0);
  process.exit(mode === "hook" ? 0 : 1);
}

if (import.meta.main) {
  runCli().catch((err) => {
    const output = pass("", "ship-feature-gate crashed before emit; fail-open: " + String(err));
    log(output, {}, { fail_open: true, error: String(err) });
    emit(output, "direct");
    process.exit(0);
  });
}
