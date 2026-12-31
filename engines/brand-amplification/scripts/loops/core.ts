// Shared primitives for the three BAE background loops. Each loop owns its own
// steps, cadence, lock, state, receipts, failure metrics and outputs; only these helpers are shared.
//
// Contracts (Anand's standing rules, owner revision 2026-12-22):
//  - structured failure metric per failure: what / why / root_cause_category / recurrence
//  - receipt per action: confirm it landed BEFORE the next step runs; no receipt => HaltError, loop stops
//  - xOS-first routing: composio -> linkedin-community -> ligosocial -> browser (last)
//  - people data lives ONLY in network/people; loops store handle/URL references, never profiles
//  - LIVE side effects (like / reply / invite) are OFF unless BAE_LOOP_LIVE=1 (build-only default)
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, delimiter } from "node:path";
import { homedir } from "node:os";

export type Route = "composio" | "linkedin-community" | "ligosocial" | "browser";
export const ROUTE_ORDER: Route[] = ["composio", "linkedin-community", "ligosocial", "browser"];
export type RootCause = "auth" | "rate_limit" | "tool_unavailable" | "timeout" | "schema" | "forbidden_action" | "receipt_mismatch" | "gate_blocked" | "paid_blocked" | "empty_result" | "unknown";

export interface LoopPaths { name: string; out: string; state: string; workspace: string }
export function loopPaths(workspace: string, name: string, stateDir?: string): LoopPaths {
  const out = join(workspace, "brand-amplification", "loop", name);
  return { name, workspace, out, state: stateDir ? join(stateDir, name) : join(out, "state") };
}
export const files = (p: LoopPaths) => ({
  metrics: join(p.out, "failure-metrics.jsonl"),
  receipts: join(p.out, "receipts.jsonl"),
  stateFile: join(p.state, "state.json"),
  lock: join(p.state, "loop.lock"),
});

/** Thrown when an action has no receipt: the loop stops, later steps do not run. */
export class HaltError extends Error { constructor(msg: string, public cause_cat: RootCause = "receipt_mismatch") { super(msg); } }
export const fail = (msg: string, cause_cat: RootCause) => Object.assign(new Error(msg), { cause_cat });

export function classify(e: unknown): RootCause {
  const c = (e as { cause_cat?: RootCause })?.cause_cat;
  if (c) return c;
  const m = String((e as Error)?.message ?? e).toLowerCase();
  if (/401|403|auth|login|not connected|token/.test(m)) return "auth";
  if (/429|rate/.test(m)) return "rate_limit";
  if (/timeout|timed out|etimedout/.test(m)) return "timeout";
  if (/enoent|not found|unavailable|no such tool/.test(m)) return "tool_unavailable";
  return "unknown";
}

export function readJsonl(p: string): Record<string, unknown>[] {
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
export function appendJsonl(p: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  mkdirSync(join(p, ".."), { recursive: true });
  appendFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
export function writeAtomic(p: string, text: string) { mkdirSync(join(p, ".."), { recursive: true }); const t = p + ".tmp"; writeFileSync(t, text); renameSync(t, p); }

export interface State { last_success: Record<string, string>; [k: string]: unknown }
export function loadState(p: LoopPaths): State { try { return JSON.parse(readFileSync(files(p).stateFile, "utf8")); } catch { return { last_success: {} }; } }
export function saveState(p: LoopPaths, s: State) { writeAtomic(files(p).stateFile, JSON.stringify(s, null, 1)); }
export function isDue(p: LoopPaths, id: string, every_hours: number, now: Date): boolean {
  const l = loadState(p).last_success[id];
  return !l || now.getTime() - Date.parse(l) >= every_hours * 3600_000;
}
export function markDone(p: LoopPaths, id: string, now: Date) { const s = loadState(p); s.last_success[id] = now.toISOString(); saveState(p, s); }

export function acquireLock(p: LoopPaths, now: Date, staleMs = 2 * 3600_000): boolean {
  mkdirSync(p.state, { recursive: true });
  const lock = files(p).lock;
  if (existsSync(lock)) {
    try { if (now.getTime() - JSON.parse(readFileSync(lock, "utf8")).ts < staleMs) return false; } catch { /* corrupt lock = stale */ }
  }
  writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: now.getTime() }));
  return true;
}
export function releaseLock(p: LoopPaths) { rmSync(files(p).lock, { force: true }); }

export function recordFailure(p: LoopPaths, runId: string, step: string, route: string | undefined, what: string, e: unknown, now: Date): RootCause {
  const cause = classify(e);
  const prior = readJsonl(files(p).metrics).filter((m) => m.step === step && m.root_cause_category === cause).length;
  appendJsonl(files(p).metrics, [{ loop: p.name, run_id: runId, step, route: route ?? null, what_failed: what, why: String((e as Error)?.message ?? e).slice(0, 300), root_cause_category: cause, recurrence: prior + 1, ts: now.toISOString() }]);
  return cause;
}

export interface Receipt { run_id: string; step: string; ok: boolean; [k: string]: unknown }
export function recordReceipt(p: LoopPaths, r: Receipt, now: Date) { appendJsonl(files(p).receipts, [{ loop: p.name, ...r, ts: now.toISOString() }]); }

/** Try routes in xOS-first order; first success wins; every failed route is a structured metric. */
export async function tryRoutes<T>(p: LoopPaths, runId: string, step: string, what: string, now: Date, fn: (route: Route) => Promise<T>, routes: Route[] = ROUTE_ORDER): Promise<{ ok: true; route: Route; value: T } | { ok: false; errors: string[] }> {
  const errors: string[] = [];
  for (const route of routes) {
    try { return { ok: true, route, value: await fn(route) }; }
    catch (e) { if (e instanceof HaltError) throw e; errors.push(`${route}: ${String((e as Error)?.message ?? e).slice(0, 160)}`); recordFailure(p, runId, step, route, `${what} via ${route}`, e, now); }
  }
  return { ok: false, errors };
}

/** R14.10: a collector that returns zero records did NOT succeed. Surface its own `error` text so the failure says why. */
export function assertNonEmpty(out: Record<string, unknown>, key: "records" | "pages", what: string): void {
  const v = out[key];
  if (!Array.isArray(v) || v.length === 0) throw fail(`${what} returned 0 ${key}${typeof out.error === "string" ? `: ${out.error.slice(0, 200)}` : ""}`, "empty_result");
}

/** Result row for a loop that did not run because it is not due or another run holds the lock (never a silent []). */
export const skippedStep = (skipped: "not_due" | "locked") => skipped === "not_due"
  ? { step: "loop", ok: true, kind: "skipped", skipped }
  : { step: "loop", ok: false, kind: "skipped", skipped, reason: "another run holds the loop lock (2h stale limit): this run did nothing, so it is not a success" };

/** LIVE side effects are opt-in. Default is dry-run so a SessionStart autostart can never act publicly. */
export const isLive = (env: Record<string, string | undefined> = process.env) => env.BAE_LOOP_LIVE === "1";

/** Real subprocess runners (claude/codex/agy) must never fire from a test run: a test that forgot to inject a mock fails loudly instead of touching a live surface. */
export function assertNotTest(what: string) {
  if (process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1") throw fail(`real ${what} runner blocked under test. FIX: inject a mock runner`, "forbidden_action");
}

/** launchd gives the daily loop a minimal PATH that excludes ~/.local/bin, where uvx (needed by linkedin-community) lives.
 * Append it when it exists, keeping existing entries and their precedence. Works with the already-installed wrapper too. */
export function loopEnv(env: Record<string, string | undefined> = process.env, exists: (path: string) => boolean = existsSync): Record<string, string | undefined> {
  const local = join(env.HOME || homedir(), ".local", "bin");
  const parts = (env.PATH ?? "").split(delimiter).filter(Boolean);
  if (!exists(local) || parts.includes(local)) return { ...env };
  return { ...env, PATH: [...parts, local].join(delimiter) };
}

/** Default read-only collector: headless Claude restricted to read tools. Callers pass a prompt that forbids writes. */
export async function headlessJson(prompt: string, allowed = "mcp__composio-connect__COMPOSIO_SEARCH_TOOLS,mcp__composio-connect__COMPOSIO_MULTI_EXECUTE_TOOL,mcp__linkedin-community__*,WebSearch"): Promise<Record<string, unknown>> {
  assertNotTest("headless claude");
  const { spawnSync } = await import("node:child_process");
  // BAE_LOOP_DISABLE=1: the headless session fires SessionStart hooks, and the installed plugin's autostart would otherwise spawn a
  // NEW loop runner from inside every collector call (found 2026-12-29: lock contention + 809 recorded ETIMEDOUTs).
  const r = spawnSync("claude", ["-p", prompt, "--allowedTools", allowed], { encoding: "utf8", timeout: Number(process.env.BAE_LOOP_CLAUDE_TIMEOUT_MS ?? 300_000), stdio: ["ignore", "pipe", "pipe"], env: { ...loopEnv(process.env), BAE_LOOP_DISABLE: "1" } });
  if (r.error) throw r.error;
  // stderr starts with permission-rule warnings; the real reason is in stdout ("Not logged in") or at the end of stderr.
  if (r.status !== 0) throw new Error(`claude exit ${r.status}: ${(r.stdout.trim().slice(0, 160) || r.stderr.trim().slice(-200))}`);
  const m = r.stdout.match(/\{[\s\S]*\}/);
  if (!m) throw fail("no JSON in collector output", "schema");
  return JSON.parse(m[0]);
}

export const FORBIDDEN_ACTION = /^(post|reply|comment|like|react|support|dm|publish|repost|share|send|invite)$/i;
/** Collectors are read-only: a record carrying a write action is rejected. */
export function rejectWriteActions(records: unknown): Record<string, unknown>[] {
  if (!Array.isArray(records)) throw fail("records is not an array", "schema");
  for (const r of records) {
    if (typeof r !== "object" || r === null) throw fail("record not an object", "schema");
    const a = (r as Record<string, unknown>).action;
    if (typeof a === "string" && FORBIDDEN_ACTION.test(a)) throw fail(`write action '${a}' returned by collector`, "forbidden_action");
  }
  return records as Record<string, unknown>[];
}

export const SURFACES = ["linkedin", "x", "substack", "threads", "instagram", "facebook", "reddit"] as const;
