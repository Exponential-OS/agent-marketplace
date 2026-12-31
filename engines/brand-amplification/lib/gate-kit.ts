/**
 * lib/gate-kit.ts — shared contract for every playbook gate (rule ids R<section>.<n>, see PLAYBOOK.md).
 *
 * A gate is a deterministic, FAIL-CLOSED check that a skill runs BEFORE an action (phase "pre") or
 * AFTER it (phase "post"). It always emits a receipt. Any finding, any thrown error, any missing or
 * unparseable input => verdict BLOCK, exit 1. There is no WARN tier: a warning nobody must act on is
 * how the 2026-12-28 first-comment miss happened.
 *
 * Reference pattern: rules/linkedin-scheduled-first-comment-48h (same exit codes, same log, same
 * sha256-tied evidence idea) and the Brand Management Bot box's gate.py.
 *
 * Usage in a gate:
 *   export const gate = defineGate({ slug, rules: ["R1.1", ...], run(input, ctx) { return findings } });
 *   export const evaluate = gate.evaluate;          // tests call this
 *   if (import.meta.main) gate.main();               // CLI: bun run handler.ts '<json>'
 * Every id in `rules` MUST be exercised by `run` (the test suite asserts one failing case per id).
 */
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * `provisional: true` marks a check against a value Anand has NOT finalized (playbook "PROVISIONAL" rules).
 * Provisional findings never BLOCK: they are reported in `receipt.pending` (clearly marked) so the
 * agent must surface them, while only FINAL rules produce a BLOCK verdict. Use `P()` to build one.
 */
export interface Finding { rule_id: string; code: string; detail: string; subject?: string; provisional?: boolean }
export interface Receipt {
  receipt_version: 1;
  gate: string;
  phase: "pre" | "post";
  rules: string[];
  verdict: "PASS" | "BLOCK";
  reason: string;
  ts: string;
  input_sha256: string;
  /** FINAL-rule violations. Non-empty => BLOCK. */
  findings: Finding[];
  /** PROVISIONAL checks: warnings pending Anand's decision. Never change the verdict. */
  pending: Finding[];
  remediation?: string;
}
export interface Ctx { now: number; phase: "pre" | "post" }
export interface GateDef {
  slug: string;
  rules: string[];
  remediation?: string;
  run: (input: any, ctx: Ctx) => Finding[];
}

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/** Compact finding constructor. */
export const F = (rule_id: string, code: string, detail: string, subject?: string): Finding => ({ rule_id, code, detail, subject });
/** Provisional (pending-decision) finding: reported, never blocking. */
export const P = (rule_id: string, code: string, detail: string, subject?: string): Finding => ({ rule_id, code, detail: `PROVISIONAL, pending owner decision: ${detail}`, subject, provisional: true });

/** Collapse whitespace so card text / post text compare word for word, not byte for byte. */
export const normText = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim();
export const wordCount = (s: string) => (normText(s) ? normText(s).split(" ").length : 0);
export const URL_RE = /https?:\/\/[^\s)>\]"']+/gi;
export const urlsIn = (s: string) => String(s ?? "").match(URL_RE) ?? [];
export const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };

const PT = "America/Los_Angeles";
/** Wall-clock parts of an instant in a time zone (default Pacific, the playbook's clock). */
export function zoned(ms: number, tz = PT) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { weekday: p.weekday as string, y: +p.year, m: +p.month, d: +p.day, hour: +p.hour, minute: +p.minute, dateKey: `${p.year}-${p.month}-${p.day}` };
}

export function defineGate(def: GateDef) {
  function evaluate(input: any, opts: { now?: number; phase?: "pre" | "post" } = {}): Receipt {
    const ctx: Ctx = { now: opts.now ?? (input?.now ? Date.parse(input.now) : Date.now()), phase: opts.phase ?? (input?.phase === "post" ? "post" : "pre") };
    let all: Finding[];
    try {
      if (input === null || typeof input !== "object" || Array.isArray(input)) throw new Error("input must be a JSON object");
      all = def.run(input, ctx);
    } catch (e: any) {
      all = [F(def.rules[0], "gate-error", `gate could not evaluate (fail closed): ${e?.message ?? e}`)];
    }
    const findings = all.filter((f) => !f.provisional);
    const pending = all.filter((f) => f.provisional);
    const block = findings.length > 0;
    const pendNote = pending.length ? `; ${pending.length} PROVISIONAL item(s) pending owner decision (not blocking)` : "";
    return {
      receipt_version: 1, gate: def.slug, phase: ctx.phase, rules: def.rules,
      verdict: block ? "BLOCK" : "PASS",
      reason: (block ? `${findings.length} violation(s) of ${[...new Set(findings.map((f) => f.rule_id))].join(", ")}` : `all ${def.rules.join(", ")} final checks passed`) + pendNote,
      ts: new Date(ctx.now).toISOString(), input_sha256: sha256(JSON.stringify(input ?? null)), findings, pending,
      remediation: block ? def.remediation ?? "Fix each finding, then re-run this gate. Do not perform the action until the receipt says PASS." : undefined,
    };
  }
  function main() {
    let raw = process.argv.slice(2).join(" ").trim();
    if (!raw) { try { raw = readFileSync(0, "utf8").trim(); } catch { raw = ""; } }
    let input: any = null;
    try { input = JSON.parse(raw); } catch { /* fail closed below */ }
    const r = input === null ? ({ ...evaluate({}), verdict: "BLOCK", reason: "input is missing or not valid JSON (fail closed)", findings: [F(def.rules[0], "input-invalid", "pass a JSON object as argv or stdin")] } as Receipt) : evaluate(input);
    console.log(JSON.stringify(r, null, 2));
    const dir = process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".career-os-state");
    try {
      mkdirSync(dirname(join(dir, "x")), { recursive: true });
      appendFileSync(join(dir, "gate-receipts.jsonl"), JSON.stringify(r) + "\n");
      appendFileSync(join(dir, "enforcement-log.jsonl"), JSON.stringify({ ts: r.ts, slug: def.slug, verdict: r.verdict, count: r.findings.length }) + "\n");
    } catch { /* receipt is already on stdout; a log failure must not turn BLOCK into PASS */ }
    process.exit(r.verdict === "BLOCK" ? 1 : 0);
  }
  return { slug: def.slug, rules: def.rules, evaluate, main };
}
