// Loop 2: Comments. Checks old posts for comments, LIKES / SUPPORTS them, and makes sure EVERY comment
// on the operator's posts has a reply from us, under BAE's jury + owner-approval rules.
//
// Gate (replyGate, pure + tested). A reply may be SENT only when ALL hold:
//   1. a draft exists for the comment (the loop collects and gates; it never invents an approval)
//   2. jury.verdict === "pass" from >= 2 distinct model families        (BAE: jury on everything public)
//   3. owner approval, when required (default: required), covers the EXACT text: approved_text_sha === sha(text)
//      so editing the text after approval voids the approval
//   4. LinkedIn: every @[Name] in the text has a resolved clickable mention (linkedin.com/in/... URL)
//   5. no duplicate: neither the comment's own `replied` flag, nor the sent ledger, nor a FRESH re-read says we already replied
// Anything short of that is NOT dropped: it is kept as pending-owner-decision with the exact text and re-raised each run.
// LIVE actions (like / reply) run only when BAE_LOOP_LIVE=1; otherwise the dry-run executor records the plan and does nothing.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { liveCommentExecutor, ROUTE_TOOLS } from "./live";
import { assertRouteSupportsSurface, assertSurface, provenanceInstruction } from "./provenance";

import { SURFACES, HaltError, assertNonEmpty, skippedStep, acquireLock, appendJsonl, fail, files, headlessJson, isDue, isLive, loopPaths, markDone, readJsonl, recordFailure, recordReceipt, releaseLock, rejectWriteActions, tryRoutes, writeAtomic, type LoopPaths, type Route } from "./core";

export const NAME = "comments";
export const STEP_EVERY_HOURS = 4;
export const MAX_DRAFTS_PER_RUN = 10;
export const stepsFor = () => SURFACES.map((s) => ({ id: `comments:${s}`, surface: s as string }));

export interface Comment { surface: string; comment_id: string; post_url: string; author_handle?: string; text?: string; comment_ts?: string; replied: boolean; is_own?: boolean; liked?: boolean; hostile?: boolean; [k: string]: unknown }
export interface Mention { name: string; url: string }
export interface Draft { surface: string; comment_id: string; text: string; mentions?: Mention[]; jury?: { verdict: string; families: string[] }; owner_approved?: boolean; approved_text_sha?: string }
export interface Policy { owner_approval_required: boolean; min_jury_families: number }
export const DEFAULT_POLICY: Policy = { owner_approval_required: true, min_jury_families: 2 };
export const sha = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 16);

export type GateResult = { action: "send" } | { action: "pending-owner-decision" | "block"; reasons: string[] };
export function replyGate(c: Comment, d: Draft | undefined, alreadyReplied: boolean, policy: Policy = DEFAULT_POLICY): GateResult {
  if (alreadyReplied) return { action: "block", reasons: ["duplicate_prevented"] };
  if (!d) return { action: "pending-owner-decision", reasons: ["no_draft"] };
  const hard: string[] = []; const soft: string[] = [];
  if (!d.text?.trim()) hard.push("empty_text");
  if (c.surface === "linkedin") {
    for (const m of d.text.matchAll(/@\[([^\]]+)\]/g)) {
      const hit = (d.mentions ?? []).find((x) => x.name === m[1]);
      if (!hit || !/^https:\/\/([a-z]+\.)?linkedin\.com\/(in|company)\/[^/\s]+/i.test(hit.url)) hard.push(`mention_unresolved:${m[1]}`);
    }
    if (/(^|\s)@(?!\[)\w/.test(d.text)) hard.push("plain_at_mention_not_clickable");
  }
  if (hard.length) return { action: "block", reasons: hard };
  const fams = new Set(d.jury?.families ?? []);
  if (d.jury?.verdict !== "pass" || fams.size < policy.min_jury_families) soft.push("jury_not_passed");
  if (policy.owner_approval_required && !(d.owner_approved === true && d.approved_text_sha === sha(d.text))) soft.push("owner_approval_missing_or_text_changed");
  return soft.length ? { action: "pending-owner-decision", reasons: soft } : { action: "send" };
}

/** Like/Support eligibility: never our own comments, never hostile/spam, never twice. */
export const shouldLike = (c: Comment) => !c.is_own && !c.hostile && c.liked !== true;

export interface Executor {
  like(c: Comment): Promise<void>;
  reply(c: Comment, d: Draft): Promise<void>;
  /** FRESH re-read, used for dedup before sending and as the receipt after acting. */
  state(c: Comment): Promise<{ liked: boolean; ourReply: boolean }>;
}
export interface Deps { collector?: (surface: string, route: Route, runId: string) => Promise<{ records: Record<string, unknown>[] }>; executor?: Executor; drafter?: (c: Comment) => Promise<Draft | undefined>; now?: Date; policy?: Policy; live?: boolean }

/** Dry-run: records what WOULD happen; state() reports nothing done, so receipts say "dry_run" rather than pretending. */
export function dryRunExecutor(p: LoopPaths): Executor {
  const log = join(p.out, "dry-run-actions.jsonl");
  return {
    async like(c) { appendJsonl(log, [{ kind: "like", surface: c.surface, comment_id: c.comment_id, post_url: c.post_url, would_do: true }]); },
    async reply(c, d) { appendJsonl(log, [{ kind: "reply", surface: c.surface, comment_id: c.comment_id, text: d.text, would_do: true }]); },
    async state() { return { liked: false, ourReply: false }; },
  };
}

export function validateComments(records: unknown): Comment[] {
  const rs = rejectWriteActions(records);
  for (const r of rs) if (typeof r.comment_id !== "string" || typeof r.post_url !== "string" || typeof r.replied !== "boolean") throw fail("comment record needs comment_id, post_url, replied", "schema");
  return rs as Comment[];
}
export const defaultCollector: NonNullable<Deps["collector"]> = async (surface, route, runId) => { assertRouteSupportsSurface(surface, route); const raw = await headlessJson(`You are the BAE comments collector (READ-ONLY). Route: ${route}. List comments on the operator's old and recent posts on ${surface}, whether the operator already replied, and whether the operator already liked/supported the comment. ${provenanceInstruction(surface)} NEVER post, reply, comment, like, DM, invite or publish. Output ONLY JSON {"source_surface":"","records":[{"comment_id":"","post_url":"","author_handle":"","text":"","comment_ts":"","replied":false,"is_own":false,"liked":false,"hostile":false}]}. run_id=${runId}`, route === "linkedin-community" ? ROUTE_TOOLS[route] : ROUTE_TOOLS[route] + ",WebSearch"); if (Array.isArray(raw.records) && raw.records.length) assertSurface(raw.records as Record<string, unknown>[], surface, raw as Record<string, unknown>); return raw as { records: Record<string, unknown>[] }; };

export function anyDue(p: LoopPaths, now: Date) { return stepsFor().some((s) => isDue(p, s.id, STEP_EVERY_HOURS, now)); }

const pendingFile = (p: LoopPaths) => join(p.out, "pending-owner-decision.jsonl");
const draftsFile = (p: LoopPaths) => join(p.out, "drafts.jsonl"); // written by the drafting + jury + approval flow; newest line per comment wins
const sentFile = (p: LoopPaths) => join(p.out, "sent-ledger.jsonl");
const likesFile = (p: LoopPaths) => join(p.out, "likes-ledger.jsonl");
/** Reddit ids appear both bare and with the t1_ prefix in comments-seen (ocawhen vs t1_ocawhen): one comment, one key. */
const key = (x: { surface: string; comment_id: string }) => `${x.surface}:${String(x.comment_id).replace(/^t[13]_/, "")}`;

export function renderPending(p: LoopPaths, runId: string, now: Date): number {
  const latest = new Map<string, Record<string, unknown>>();
  for (const r of readJsonl(pendingFile(p))) latest.set(key(r as never), r);
  const sent = new Set(readJsonl(sentFile(p)).map((r) => key(r as never)));
  const open = [...latest.values()].filter((r) => !sent.has(key(r as never)));
  const L = ["---", "name: comments-pending-owner-decision", "type: derived-list", `created: ${now.toISOString()}`, "who: bae background loop 2 (comments)", "why: replies that still need the owner's decision, exact text kept, re-raised every run, never dropped", "---", "", `# Pending owner decision (${open.length})`, ""];
  for (const r of open) L.push(`- [${r.surface}] comment ${r.comment_id} on ${r.post_url} (re-raised ${r.raised_count}x; ${(r.reasons as string[]).join(", ")})`, `  comment: ${String(r.comment_text ?? "").replace(/\s+/g, " ").slice(0, 200)}`, `  draft (exact): ${r.draft_text ?? "(none yet)"}`);
  writeAtomic(join(p.out, "pending-owner-decision.md"), L.join("\n") + "\n");
  recordReceipt(p, { run_id: runId, step: "render:pending", ok: true, open: open.length }, now);
  return open.length;
}

export async function run(workspace: string, deps: Deps = {}, stateDir?: string) {
  const p = loopPaths(workspace, NAME, stateDir); const now = deps.now ?? new Date(); const policy = deps.policy ?? DEFAULT_POLICY;
  const live = deps.live ?? isLive();
  const collector = deps.collector ?? defaultCollector; const f = files(p);
  const seenLog = join(p.out, "comments-seen.jsonl");
  if (!acquireLock(p, now)) return [skippedStep("locked")];
  const runId = `${NAME}-${now.toISOString().replace(/[:.]/g, "")}`; const results: Record<string, unknown>[] = [];
  const exec = deps.executor ?? (live ? liveCommentExecutor({ p, runId, now }) : dryRunExecutor(p));
  try {
    // PHASE 1: collect (read-only), with receipt.
    for (const s of stepsFor().filter((x) => isDue(p, x.id, STEP_EVERY_HOURS, now))) {
      const got = await tryRoutes(p, runId, s.id, `comment collection on ${s.surface}`, now, async (route) => {
        assertRouteSupportsSurface(s.surface, route); const raw = await collector(s.surface, route, runId); assertNonEmpty(raw as Record<string, unknown>, "records", `${route} comments collector`);
        const checked = validateComments(raw.records); assertSurface(checked as unknown as Record<string, unknown>[], s.surface);
        const recs = checked.map((r) => ({ ...r, surface: s.surface, run_id: runId, route, collected_at: now.toISOString() }));
        const before = readJsonl(seenLog).filter((r) => r.run_id === runId && r.surface === s.surface).length;
        appendJsonl(seenLog, recs);
        const landed = readJsonl(seenLog).filter((r) => r.run_id === runId && r.surface === s.surface).length - before;
        const ok = recs.length > 0 && landed === recs.length; recordReceipt(p, { run_id: runId, step: s.id, route, expected: recs.length, landed, ok }, now); // R14.10: 0 === 0 is not a receipt
        if (!ok) { recordFailure(p, runId, s.id, route, `receipt for ${s.id}`, fail("collection receipt mismatch", "receipt_mismatch"), now); throw new HaltError(`no receipt for ${s.id}`); }
        return recs.length;
      });
      if (got.ok) { markDone(p, s.id, now); results.push({ step: s.id, ok: true, kind: "collect", route: got.route, landed: got.value, receipt_ok: true }); } else results.push({ step: s.id, ok: false, kind: "collect", landed: 0, reason: got.errors.join(" | ").slice(0, 600) });
    }
    // PHASE 2: act on the latest state of every comment, oldest first.
    const latest = new Map<string, Comment>();
    for (const r of readJsonl(seenLog)) latest.set(key(r as never), r as Comment);
    const drafts = new Map<string, Draft>(); for (const d of readJsonl(draftsFile(p))) drafts.set(key(d as never), d as unknown as Draft);
    const sent = new Set(readJsonl(sentFile(p)).map((r) => key(r as never)));
    const liked = new Set(readJsonl(likesFile(p)).map((r) => key(r as never)));
    const pending = new Map<string, Record<string, unknown>>(); for (const r of readJsonl(pendingFile(p))) pending.set(key(r as never), r);
    let drafted = 0; let attempted = 0; let confirmed = 0; const flagged: string[] = [];
    const open = [...latest.values()].filter((c) => !c.is_own).sort((a, b) => String(a.comment_ts ?? "").localeCompare(String(b.comment_ts ?? "")));
    for (const c of open) {
      const k = key(c);
      try {
      // Like / Support
      // Dedup likes the same way as replies: own ledger first, then a FRESH read (the collected flag can be stale).
      if (shouldLike(c) && !liked.has(k) && !(live && (await exec.state(c)).liked)) {
        attempted++; await exec.like(c);
        if (live) {
          const st = await exec.state(c);
          const ok = st.liked; recordReceipt(p, { run_id: runId, step: `like:${k}`, ok }, now);
          if (!ok) { recordFailure(p, runId, `like:${k}`, undefined, "like not confirmed", fail("like receipt mismatch", "receipt_mismatch"), now); throw new HaltError(`no receipt for like ${k}`); }
          appendJsonl(likesFile(p), [{ surface: c.surface, comment_id: c.comment_id, liked_at: now.toISOString() }]); liked.add(k); confirmed++;
        } else { recordReceipt(p, { run_id: runId, step: `like:${k}`, ok: true, dry_run: true }, now); confirmed++; }
      }
      // Reply
      if (c.replied || sent.has(k)) continue;
      let draft = drafts.get(k);
      if (!draft && deps.drafter && drafted < MAX_DRAFTS_PER_RUN) {
        drafted++;
        try { draft = await deps.drafter(c); } catch (e) { recordFailure(p, runId, `draft:${k}`, undefined, "reply drafting", e, now); }
      }
      if (draft && !drafts.has(k)) appendJsonl(draftsFile(p), [{ ...draft, surface: c.surface, comment_id: c.comment_id, drafted_at: now.toISOString() }]);
      // Dedup: a FRESH read decides, the collected flag can be hours old.
      const fresh = live ? (await exec.state(c)).ourReply : false;
      const g = replyGate(c, draft, fresh || c.replied || sent.has(k), policy);
      if (g.action === "send" && draft) {
        attempted++; await exec.reply(c, draft);
        if (live) {
          const ok = (await exec.state(c)).ourReply; recordReceipt(p, { run_id: runId, step: `reply:${k}`, ok }, now);
          if (!ok) { recordFailure(p, runId, `reply:${k}`, undefined, "reply not confirmed", fail("reply receipt mismatch", "receipt_mismatch"), now); throw new HaltError(`no receipt for reply ${k}`); }
          appendJsonl(sentFile(p), [{ surface: c.surface, comment_id: c.comment_id, text_sha: sha(draft.text), sent_at: now.toISOString() }]); sent.add(k); confirmed++;
        } else { recordReceipt(p, { run_id: runId, step: `reply:${k}`, ok: true, dry_run: true, would_send_sha: sha(draft.text) }, now); confirmed++; }
      } else if (g.action === "block" && g.reasons.includes("duplicate_prevented")) {
        recordReceipt(p, { run_id: runId, step: `reply:${k}`, ok: true, skipped: "duplicate_prevented" }, now);
      } else if (g.action === "pending-owner-decision" || g.action === "block") {
        if (g.action === "block") recordFailure(p, runId, `reply:${k}`, undefined, "reply blocked by gate", fail(g.reasons.join(","), "gate_blocked"), now);
        const prev = pending.get(k);
        const row = { surface: c.surface, comment_id: c.comment_id, post_url: c.post_url, comment_text: c.text ?? "", draft_text: draft?.text ?? null, status: g.action === "block" ? "blocked" : "pending-owner-decision", reasons: g.reasons, first_raised_at: prev?.first_raised_at ?? now.toISOString(), raised_count: ((prev?.raised_count as number) ?? 0) + 1, last_raised_at: now.toISOString() };
        appendJsonl(pendingFile(p), [row]); pending.set(k, row);
      }
      } catch (e) {
        // A reply that may have gone out but is unconfirmed can double-post on the next run: that still halts the whole loop.
        if (e instanceof HaltError && String(e.message).startsWith("no receipt for reply")) throw e;
        // Anything else (e.g. reddit comment_state unsupported on every route, a like with no receipt) skips THIS item, flags it loudly, and the loop continues.
        recordFailure(p, runId, `item:${k}`, undefined, "item skipped, could not be confirmed", e, now);
        const prev = pending.get(k);
        const row = { surface: c.surface, comment_id: c.comment_id, post_url: c.post_url, comment_text: c.text ?? "", draft_text: null, status: "unconfirmable", reasons: [String((e as Error).message).slice(0, 200)], first_raised_at: prev?.first_raised_at ?? now.toISOString(), raised_count: ((prev?.raised_count as number) ?? 0) + 1, last_raised_at: now.toISOString() };
        appendJsonl(pendingFile(p), [row]); pending.set(k, row); flagged.push(k);
      }
    }
    renderPending(p, runId, now);
    // R14.10: every attempted action needs a receipt; a flagged item makes the step (and the run) fail loudly.
    results.push({ step: "actions", kind: "action", ok: flagged.length === 0 && attempted === confirmed, attempted, confirmed, flagged, dry_run: !live, reason: flagged.length ? `${flagged.length} item(s) flagged unconfirmable: ${flagged.slice(0, 5).join(", ")}` : undefined });
    return results;
  } catch (e) { results.push({ step: "halt", ok: false, kind: "halt", halted: String((e as Error).message) }); return results; }
  finally { releaseLock(p); }
}
