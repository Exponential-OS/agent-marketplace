#!/usr/bin/env bun
/**
 * handler.ts — LINKEDIN SCHEDULED FIRST-COMMENT 48h gate (rule id: linkedin-scheduled-first-comment-48h).
 *
 * Standing rule (Anand, 2026-12-28): every scheduled LinkedIn post must have a non-empty,
 * jury-passed, essay-linking first_comment SAVED at least 48h before its scheduled publish time,
 * with the jury result tied to the EXACT text (sha256). Missing => fail closed. No brief or status
 * report may say a first comment "will go up" unless that field is saved and jury-passed.
 *
 * Origin: 2026-12-28 the post "Build the harness before the product." went live 08:00 PT with no
 * saved first comment; none was posted until 14:21 PT. The brief had implied one would follow.
 * Reference implementation on the Brand Management Bot box: gate.py first-comment-check. This is the
 * xOS BAE port (TypeScript/Bun per P4), same rule id, so both enforce one contract.
 *
 * Post shape (linkedin-posts.json `posts[]`, or a bare array):
 *   { scheduled_at | (date + time "HH:MM <IANA tz>"), status, type?,
 *     first_comment: { text, saved_at, jury: { verdict:"PASS", text_sha256, families:[>=2], at } } }
 *
 * Input JSON (argv or stdin):
 *   { "target": "/abs/linkedin-posts.json", "now": ISO?, "lead_hours": 48?,
 *     "claims_file": "/abs/brief-or-status.md"? }
 * Exit: 0=PASS, 1=BLOCK.  No WARN tier: fail closed.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SLUG = "linkedin-scheduled-first-comment-48h";
export const DEFAULT_LEAD_HOURS = 48;
const DONE = /^(published|posted|live|sent|cancelled|canceled|skipped|retired)$/i;
// Group posts carry no first comment by design (links go in the body); only FEED posts are in scope.
const OUT_OF_SCOPE_TYPES = /^(linkedin_group|group|linkedin_comment|comment|reply)$/i;
const CLAIM = /first[- ]comment[^.\n]{0,60}\b(will (go|be)\s+(up|posted|live|added)|is (queued|scheduled|ready|set)|goes? up|to follow|will follow|will post)|\b(will|to)\s+(post|add|drop)\s+(the|a|its)\s+first[- ]comment/i;

export interface Finding { post: string; code: string; detail: string }
export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function tzOffsetMs(utcMs: number, tz: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}

/** Scheduled instant in ms, or null when it cannot be determined (caller fails closed). */
export function scheduledMs(post: any): number | null {
  if (typeof post.scheduled_at === "string") { const t = Date.parse(post.scheduled_at); return Number.isNaN(t) ? null : t; }
  const m = typeof post.time === "string" ? post.time.match(/^(\d{1,2}):(\d{2})\s+(\S+)$/) : null;
  const d = typeof post.date === "string" ? post.date.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
  if (!m || !d) return null;
  try {
    const guess = Date.UTC(+d[1], +d[2] - 1, +d[3], +m[1], +m[2]);
    let t = guess - tzOffsetMs(guess, m[3]);
    t = guess - tzOffsetMs(t, m[3]);
    return t;
  } catch { return null; }
}

export function checkPost(post: any, idx: number, nowMs: number, leadH: number): Finding[] {
  const id = String(post.post_url ?? post.id ?? `${post.date ?? "?"} ${post.time ?? "?"} #${idx}`);
  const bad = (code: string, detail: string): Finding[] => [{ post: id, code, detail }];
  const when = scheduledMs(post);
  if (when === null) return bad("schedule-unparseable", "cannot determine the scheduled publish time; set scheduled_at (ISO 8601) or date + 'HH:MM <IANA tz>'");
  const deadline = when - leadH * 3600_000;
  const fc = post.first_comment;
  if (fc === undefined || fc === null || fc === "") return bad("first-comment-missing", `no first_comment saved; it was due ${new Date(deadline).toISOString()} (${leadH}h before publish)`);
  if (typeof fc !== "object") return bad("first-comment-unjuried", "first_comment is a bare string; it needs {text, saved_at, jury:{verdict,text_sha256,families,at}}");
  const text = typeof fc.text === "string" ? fc.text : "";
  if (!text.trim()) return bad("first-comment-empty", "first_comment.text is empty");
  if (!/https?:\/\/\S+/i.test(text)) return bad("first-comment-no-essay-link", "first comment must link the essay (an https URL)");
  const out: Finding[] = [];
  const saved = Date.parse(fc.saved_at ?? "");
  if (Number.isNaN(saved)) out.push({ post: id, code: "saved-at-invalid", detail: "first_comment.saved_at missing or not ISO 8601" });
  else if (saved > deadline) out.push({ post: id, code: "saved-too-late", detail: `saved ${fc.saved_at}, must be at or before ${new Date(deadline).toISOString()} (${leadH}h before publish)` });
  const j = fc.jury;
  if (!j || typeof j !== "object") { out.push({ post: id, code: "jury-missing", detail: "no jury result on first_comment" }); return out; }
  if (String(j.verdict).toUpperCase() !== "PASS") out.push({ post: id, code: "jury-not-pass", detail: `jury verdict is ${j.verdict}` });
  if (!Array.isArray(j.families) || new Set(j.families).size < 2) out.push({ post: id, code: "jury-single-family", detail: "jury needs >=2 distinct model families" });
  if (j.text_sha256 !== sha256(text)) out.push({ post: id, code: "jury-text-mismatch", detail: "jury.text_sha256 does not match sha256(first_comment.text); the text was edited after the jury, or the hash is wrong. Re-run the jury on the exact text" });
  const jat = Date.parse(j.at ?? "");
  if (Number.isNaN(jat)) out.push({ post: id, code: "jury-at-invalid", detail: "jury.at missing or not ISO 8601" });
  else if (jat > deadline) out.push({ post: id, code: "jury-too-late", detail: `jury ran ${j.at}, must be at or before ${new Date(deadline).toISOString()}` });
  return out;
}

export function loadPosts(raw: any): any[] {
  const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.posts) ? raw.posts : [];
  return arr.filter((p: any) => p && typeof p === "object" && !DONE.test(String(p.status ?? "")) && !OUT_OF_SCOPE_TYPES.test(String(p.type ?? "")));
}

export interface Result { verdict: "PASS" | "BLOCK"; reason: string; findings: Finding[]; remediation?: string; checked: number }

export function evaluate(input: { posts?: any; claimsText?: string; now?: string; leadHours?: number; targetMissing?: boolean }): Result {
  const nowMs = input.now ? Date.parse(input.now) : Date.now();
  const lead = input.leadHours ?? DEFAULT_LEAD_HOURS;
  const findings: Finding[] = [];
  const posts = input.targetMissing ? [] : loadPosts(input.posts);
  if (input.targetMissing) findings.push({ post: "(target)", code: "posts-file-missing", detail: "posts file not found or unreadable; cannot prove any first comment exists (fail closed)" });
  posts.forEach((p, i) => findings.push(...checkPost(p, i, nowMs, lead)));
  if (input.claimsText && CLAIM.test(input.claimsText)) {
    if (input.targetMissing) findings.push({ post: "(claims)", code: "claim-without-evidence", detail: "text says a first comment will go up, but no posts file was supplied to prove it" });
    else if (findings.length) findings.push({ post: "(claims)", code: "claim-false", detail: "text says a first comment will go up, but the posts above do not have a saved, jury-passed first_comment" });
  }
  const fix = "Save first_comment {text (links the essay), saved_at, jury:{verdict:PASS, text_sha256: sha256(text), families:[>=2], at}} at least " + lead + "h before publish, or reschedule the post to >=" + lead + "h after the jury passes. Do not state in any brief that a first comment will go up until this field is saved.";
  return findings.length
    ? { verdict: "BLOCK", reason: `${findings.length} violation(s) across ${posts.length} scheduled post(s)`, findings, remediation: fix, checked: posts.length }
    : { verdict: "PASS", reason: `${posts.length} scheduled post(s) carry a saved, jury-passed first comment >=${lead}h ahead`, findings: [], checked: posts.length };
}

function readInput(): any {
  const argv = process.argv.slice(2).join(" ").trim();
  if (argv) { try { return JSON.parse(argv); } catch { return { target: argv }; } }
  return {};
}

if (import.meta.main) {
  const inp = readInput();
  let posts: any; let targetMissing = true;
  if (inp.target && existsSync(inp.target)) { try { posts = JSON.parse(readFileSync(inp.target, "utf8")); targetMissing = false; } catch {} }
  const claimsText = inp.claims_file && existsSync(inp.claims_file) ? readFileSync(inp.claims_file, "utf8") : undefined;
  const r = evaluate({ posts, claimsText, now: inp.now, leadHours: inp.lead_hours, targetMissing });
  console.log(JSON.stringify({ rule_slug: SLUG, ...r }, null, 2));
  try { appendFileSync(join(process.env.CLAUDE_PLUGIN_DATA ?? join(homedir(), ".career-os-state"), "enforcement-log.jsonl"), JSON.stringify({ ts: new Date().toISOString(), slug: SLUG, verdict: r.verdict, count: r.findings.length }) + "\n"); } catch {}
  process.exit(r.verdict === "BLOCK" ? 1 : 0);
}
