import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopPaths, acquireLock, releaseLock, classify, isLive } from "../scripts/loops/core";
import * as M from "../scripts/loops/metrics-learning";
import * as C from "../scripts/loops/comments";
import * as I from "../scripts/loops/company-invites";
import { loopsToStart, LOOPS } from "../scripts/background-loop";

const ws = () => { const w = mkdtempSync(join(tmpdir(), "bae-loops-")); mkdirSync(join(w, "brand-amplification"), { recursive: true }); return w; };
const jl = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const T0 = new Date("2026-12-22T10:00:00Z");

describe("autostart: all three loops start when the skill loads", () => {
  test("fresh BAE workspace starts all three, separately", () => {
    expect(loopsToStart(ws(), T0, undefined, {}).sort()).toEqual(["comments", "company-invites", "metrics-learning"]);
    expect(LOOPS.map((l) => l.name)).toHaveLength(3);
  });
  test("opt-outs and non-BAE workspaces start nothing / one fewer", () => {
    const w = ws();
    expect(loopsToStart(w, T0, undefined, { BAE_LOOP_DISABLE: "1" })).toEqual([]);
    expect(loopsToStart(w, T0, undefined, { BAE_LOOP_DISABLE_ONLY: "comments" })).not.toContain("comments");
    expect(loopsToStart(mkdtempSync(join(tmpdir(), "nobae-")), T0, undefined, {})).toEqual([]);
  });
  test("hook wiring runs --autostart on SessionStart", () => {
    const h = JSON.parse(readFileSync(join(import.meta.dir, "..", "hooks", "hooks.json"), "utf8"));
    expect(JSON.stringify(h.hooks.SessionStart)).toContain("background-loop.ts");
    expect(JSON.stringify(h.hooks.SessionStart)).toContain("--autostart");
  });
  test("live is opt-in only", () => { expect(isLive({})).toBe(false); expect(isLive({ BAE_LOOP_LIVE: "1" })).toBe(true); });
  test("each loop has its own lock", () => {
    const w = ws(); const a = loopPaths(w, "metrics-learning"); const b = loopPaths(w, "comments");
    expect(acquireLock(a, T0)).toBe(true); expect(acquireLock(a, new Date(T0.getTime() + 60_000))).toBe(false);
    expect(acquireLock(b, T0)).toBe(true);
    expect(acquireLock(a, new Date(T0.getTime() + 3 * 3600_000))).toBe(true);
    releaseLock(a); releaseLock(b);
  });
  test("classify", () => { expect(classify(new Error("401 not connected"))).toBe("auth"); expect(classify(new Error("429"))).toBe("rate_limit"); });
});

describe("loop 1: metrics & learning", () => {
  const rec = (u: string, fmt: string, likes: number) => ({ post_url: u, format: fmt, metrics: { impressions: 1000, likes, comments: 0, shares: 0 } });
  const collector: M.Collector = async (s) => ({ records: s === "x" ? [rec("a", "carousel", 100), rec("b", "carousel", 90), rec("c", "carousel", 110), rec("d", "text", 5), rec("e", "text", 4), rec("f", "text", 6)] : [] });
  test("collects, enhances, writes history + learnings, receipts ok", async () => {
    const w = ws(); await M.run(w, { collector, now: T0 });
    const p = loopPaths(w, M.NAME);
    const stats = jl(join(p.out, "post-stats.jsonl")); expect(stats[0].engagement_rate).toBe(0.1);
    expect(jl(join(w, "brand-amplification/signals/performance-history.jsonl"))).toHaveLength(6);
    const L = JSON.parse(readFileSync(join(w, "brand-amplification/signals/performance-learnings.json"), "utf8")).surfaces.x;
    expect(L.working.map((r: any) => r.value)).toEqual(["carousel"]);
    expect(L.not_working.map((r: any) => r.value)).toEqual(["text"]);
    const rc = jl(join(p.out, "receipts.jsonl"));
    expect(rc.every((r) => r.ok)).toBe(true);
    expect(rc.some((r) => r.step === "learn:write-back")).toBe(true);
  });
  test("cadence: not due within 6h, due after", async () => {
    const everywhere: M.Collector = async () => ({ records: [rec("a", "carousel", 1)] });
    const w = ws(); await M.run(w, { collector: everywhere, now: T0 }); const p = loopPaths(w, M.NAME);
    expect(M.anyDue(p, new Date(T0.getTime() + 3600_000))).toBe(false);
    expect(M.anyDue(p, new Date(T0.getTime() + 7 * 3600_000))).toBe(true);
  });
  test("xOS-first fallback + structured failure with recurrence", async () => {
    const w = ws(); const calls: string[] = [];
    const flaky: M.Collector = async (s, route) => { calls.push(route); if (route === "composio") throw new Error("401 not connected"); return collector(s, route, "r"); };
    await M.run(w, { collector: flaky, now: T0 });
    expect(calls.slice(0, 2)).toEqual(["composio", "linkedin-community"]);
    await M.run(w, { collector: flaky, now: new Date("2026-12-23T10:00:00Z") });
    const m = jl(join(loopPaths(w, M.NAME).out, "failure-metrics.jsonl")).filter((x) => x.step === "stats:x" && x.route === "composio");
    expect(m[0]).toMatchObject({ loop: "metrics-learning", root_cause_category: "auth", recurrence: 1 });
    expect(m[1].recurrence).toBe(2);
  });
  test("collector returning a write action is rejected, nothing lands", async () => {
    const w = ws(); await M.run(w, { collector: async () => ({ records: [{ action: "like", post_url: "u", metrics: {} }] }), now: T0 });
    expect(existsSync(join(loopPaths(w, M.NAME).out, "post-stats.jsonl"))).toBe(false);
    expect(jl(join(loopPaths(w, M.NAME).out, "failure-metrics.jsonl")).every((m) =>
      (m.route === "linkedin-community" && m.step !== "stats:linkedin") ? m.root_cause_category === "tool_unavailable" : m.root_cause_category === "forbidden_action")).toBe(true);
  });
});

describe("loop 2: comments gate", () => {
  const c: C.Comment = { surface: "linkedin", comment_id: "1", post_url: "p", replied: false };
  const approved = (text: string, extra: Partial<C.Draft> = {}): C.Draft => ({ surface: "linkedin", comment_id: "1", text, jury: { verdict: "pass", families: ["claude", "gpt"] }, owner_approved: true, approved_text_sha: C.sha(text), ...extra });
  test("approved + jury-passed + exact text sends", () => expect(C.replyGate(c, approved("Thanks!"), false).action).toBe("send"));
  test("no draft stays pending, never dropped", () => expect(C.replyGate(c, undefined, false)).toEqual({ action: "pending-owner-decision", reasons: ["no_draft"] }));
  test("missing owner approval is pending", () => expect(C.replyGate(c, { ...approved("Hi"), owner_approved: false }, false).action).toBe("pending-owner-decision"));
  test("editing text after approval voids approval", () => expect(C.replyGate(c, { ...approved("Hi"), text: "Hi there" }, false).action).toBe("pending-owner-decision"));
  test("single-family or failed jury is pending", () => {
    expect(C.replyGate(c, approved("Hi", { jury: { verdict: "pass", families: ["claude"] } }), false).action).toBe("pending-owner-decision");
    expect(C.replyGate(c, approved("Hi", { jury: { verdict: "fail", families: ["claude", "gpt"] } }), false).action).toBe("pending-owner-decision");
  });
  test("linkedin mention must be a real clickable mention", () => {
    expect(C.replyGate(c, approved("Thanks @[Jane Doe]!"), false)).toMatchObject({ action: "block", reasons: ["mention_unresolved:Jane Doe"] });
    expect(C.replyGate(c, approved("Thanks @[Jane Doe]!", { mentions: [{ name: "Jane Doe", url: "https://www.linkedin.com/in/janedoe" }] }), false).action).toBe("send");
    expect(C.replyGate(c, approved("Thanks @jane!"), false).action).toBe("block");
  });
  test("duplicate is blocked", () => expect(C.replyGate(c, approved("Hi"), true)).toEqual({ action: "block", reasons: ["duplicate_prevented"] }));
  test("like skips own, hostile, already-liked", () => {
    expect(C.shouldLike({ ...c })).toBe(true); expect(C.shouldLike({ ...c, is_own: true })).toBe(false);
    expect(C.shouldLike({ ...c, hostile: true })).toBe(false); expect(C.shouldLike({ ...c, liked: true })).toBe(false);
  });
});

describe("loop 2: comments run", () => {
  const coll = async () => ({ records: [{ comment_id: "1", post_url: "p", author_handle: "a", text: "great", comment_ts: "1", replied: false, is_own: false }, { comment_id: "2", post_url: "p", text: "mine", replied: true, is_own: true }] });
  const only = (s: string) => async (surface: string) => (surface === s ? coll() : { records: [] });
  function fake(state = { liked: false, ourReply: false }) {
    const calls: string[] = [];
    return { calls, exec: { async like() { calls.push("like"); state.liked = true; }, async reply() { calls.push("reply"); state.ourReply = true; }, async state() { return { ...state }; } } as C.Executor };
  }
  const seedDraft = (w: string, text: string) => {
    const p = loopPaths(w, C.NAME); mkdirSync(p.out, { recursive: true });
    writeFileSync(join(p.out, "drafts.jsonl"), JSON.stringify({ surface: "linkedin", comment_id: "1", text, jury: { verdict: "pass", families: ["claude", "gemini"] }, owner_approved: true, approved_text_sha: C.sha(text) }) + "\n");
    return p;
  };
  test("dry-run (default): unapproved reply stays pending with exact text, re-raised, nothing sent", async () => {
    const w = ws(); const drafter = async () => ({ surface: "linkedin", comment_id: "1", text: "Exact draft text." }) as C.Draft;
    await C.run(w, { collector: only("linkedin"), drafter, now: T0 });
    await C.run(w, { collector: only("linkedin"), drafter, now: new Date(T0.getTime() + 5 * 3600_000) });
    const p = loopPaths(w, C.NAME); const pend = jl(join(p.out, "pending-owner-decision.jsonl"));
    expect(pend.at(-1)).toMatchObject({ status: "pending-owner-decision", draft_text: "Exact draft text.", raised_count: 2 });
    expect(readFileSync(join(p.out, "pending-owner-decision.md"), "utf8")).toContain("Exact draft text.");
    expect(existsSync(join(p.out, "sent-ledger.jsonl"))).toBe(false);
    expect(jl(join(p.out, "dry-run-actions.jsonl")).every((a) => a.kind === "like")).toBe(true);
  });
  test("live with fake executor: approved draft sends once, receipts confirm, rerun does not duplicate", async () => {
    const w = ws(); const f = fake(); const p = seedDraft(w, "Thank you!");
    await C.run(w, { collector: only("linkedin"), executor: f.exec, live: true, now: T0 });
    expect(f.calls).toEqual(["like", "reply"]);
    expect(jl(join(p.out, "sent-ledger.jsonl"))).toHaveLength(1);
    await C.run(w, { collector: only("linkedin"), executor: f.exec, live: true, now: new Date(T0.getTime() + 5 * 3600_000) });
    expect(f.calls).toEqual(["like", "reply"]);
  });
  test("fresh re-read says we already replied: no reply sent", async () => {
    const w = ws(); const f = fake({ liked: true, ourReply: true }); seedDraft(w, "Hi");
    await C.run(w, { collector: only("linkedin"), executor: f.exec, live: true, now: T0 });
    expect(f.calls).not.toContain("reply");
  });
  test("no receipt for a reply halts the loop and records a failure metric", async () => {
    const w = ws(); const p = seedDraft(w, "Hi");
    const liar: C.Executor = { async like() {}, async reply() {}, async state() { return { liked: true, ourReply: false }; } };
    const res = await C.run(w, { collector: only("linkedin"), executor: liar, live: true, now: T0 });
    expect(res.at(-1)).toMatchObject({ step: "halt", ok: false });
    expect(jl(join(p.out, "failure-metrics.jsonl")).some((m) => m.root_cause_category === "receipt_mismatch")).toBe(true);
    expect(existsSync(join(p.out, "sent-ledger.jsonl"))).toBe(false);
  });
  test("live default executor under test: real runner is blocked, loop halts, nothing is sent", async () => {
    const w = ws(); const res = await C.run(w, { collector: only("linkedin"), live: true, now: T0 });
    // R14.10: an item the loop cannot confirm is skipped and flagged loudly (no halt of the whole loop), and nothing is sent.
    expect(res.at(-1)).toMatchObject({ step: "actions", kind: "action", ok: false, flagged: ["linkedin:1"] });
    expect(existsSync(join(loopPaths(w, C.NAME).out, "sent-ledger.jsonl"))).toBe(false);
  });
});

describe("loop 3: company follow invites", () => {
  const pages: I.Page[] = [{ company_id: "1", name: "Alpha", credits_remaining: 2 }, { company_id: "2", name: "Beta", credits_remaining: 0 }, { company_id: "3", name: "New Page", credits_remaining: 5 }];
  function people(w: string, n: number) { const d = join(w, "network", "people"); mkdirSync(d, { recursive: true }); for (let i = 0; i < n; i++) writeFileSync(join(d, `p${i}.json`), JSON.stringify({ linkedin: `https://www.linkedin.com/in/p${i}` })); writeFileSync(join(d, "nolink.json"), "{}"); }
  const seedReg = (w: string) => writeFileSync(join(w, "brand-amplification", "linkedin-company-invites.json"), JSON.stringify({ schema_version: "1.0.0", companies: [{ company_id: "1", name: "Alpha", status: "active", total_invited_tracked: 9, notes: "keep me" }, { company_id: "99", name: "Gone", status: "active" }] }));
  test("discovers ALL pages dynamically, merges into registry keeping fields, flags vanished pages", async () => {
    const w = ws(); seedReg(w); people(w, 3);
    await I.run(w, { discover: async () => ({ pages }), now: T0 });
    const reg = JSON.parse(readFileSync(I.registryPath(w), "utf8"));
    expect(reg.companies.map((c: any) => c.company_id).sort()).toEqual(["1", "2", "3", "99"]);
    expect(reg.companies.find((c: any) => c.company_id === "1")).toMatchObject({ notes: "keep me", total_invited_tracked: 9, credits_remaining: 2 });
    expect(reg.companies.find((c: any) => c.company_id === "99").status).toBe("not_seen_in_discovery");
    expect(reg.companies.find((c: any) => c.company_id === "3").invite_url).toContain("/3/admin");
  });
  test("dry-run plans invites bounded by each page's credits, sends nothing", async () => {
    const w = ws(); people(w, 10); const r = await I.run(w, { discover: async () => ({ pages }), now: T0 });
    expect(r.find((x: any) => x.company_id === "1")).toMatchObject({ planned: 2, dry_run: true });
    expect(r.find((x: any) => x.company_id === "2")).toMatchObject({ planned: 0, reason: "no_credits" });
    expect(r.find((x: any) => x.company_id === "3")).toMatchObject({ planned: 5 });
    expect(existsSync(join(loopPaths(w, I.NAME).out, "invited-ledger.jsonl"))).toBe(false);
  });
  test("live fake executor: never exceeds credits, receipt confirms credit drop, ledger prevents repeats", async () => {
    const w = ws(); people(w, 10); const credits = new Map([["1", 2], ["2", 0], ["3", 5]]); const sent: Record<string, number> = {};
    const exec: I.InviteExecutor = { async invite(pg, ppl) { sent[pg.company_id] = (sent[pg.company_id] ?? 0) + ppl.length; credits.set(pg.company_id, credits.get(pg.company_id)! - ppl.length); return { invited: ppl.length }; }, async credits(pg) { return credits.get(pg.company_id)!; } };
    await I.run(w, { discover: async () => ({ pages }), executor: exec, live: true, now: T0 });
    expect(sent).toEqual({ "1": 2, "3": 5 });
    const ledgerPath = join(loopPaths(w, I.NAME).out, "invited-ledger.jsonl");
    expect(jl(ledgerPath)).toHaveLength(7);
    credits.set("1", 2);
    await I.run(w, { discover: async () => ({ pages: [{ ...pages[0], credits_remaining: 2 }] }), executor: exec, live: true, now: new Date(T0.getTime() + 25 * 3600_000) });
    expect(new Set(jl(ledgerPath).filter((r) => r.company_id === "1").map((r) => r.slug)).size).toBe(4);
  });
  test("executor claiming more than free credits halts", async () => {
    const w = ws(); people(w, 10);
    const bad: I.InviteExecutor = { async invite() { return { invited: 99 }; }, async credits() { return 2; } };
    const r = await I.run(w, { discover: async () => ({ pages: [pages[0]] }), executor: bad, live: true, now: T0 });
    expect(r.at(-1)).toMatchObject({ step: "halt" });
  });
  test("no receipt (credits did not drop) halts before the next page", async () => {
    const w = ws(); people(w, 10); let invitedPages = 0;
    const liar: I.InviteExecutor = { async invite(_p, ppl) { invitedPages++; return { invited: ppl.length }; }, async credits(pg) { return pg.credits_remaining; } };
    const r = await I.run(w, { discover: async () => ({ pages: [pages[0], pages[2]] }), executor: liar, live: true, now: T0 });
    expect(invitedPages).toBe(1); expect(r.at(-1)).toMatchObject({ step: "halt" });
    expect(jl(join(loopPaths(w, I.NAME).out, "failure-metrics.jsonl")).some((m) => m.root_cause_category === "receipt_mismatch")).toBe(true);
  });
  test("paid routes are rejected", () => {
    expect(() => I.assertFree({ tool: "COMPOSIO_OUTBOUND_SEAT" })).toThrow();
    expect(() => I.assertFree({ paid: true })).toThrow();
    expect(() => I.assertFree({ tool: "linkedin-community" })).not.toThrow();
  });
  test("paid discovery on composio falls back to the next free route (ligosocial)", async () => {
    const w = ws(); people(w, 2); const routes: string[] = [];
    await I.run(w, { discover: async (route) => { routes.push(route); if (route === "composio") return { pages, meta: { tool: "composio_outbound_seat" } }; return { pages }; }, now: T0 });
    expect(routes).toEqual(["composio", "ligosocial"]);
    expect(jl(join(loopPaths(w, I.NAME).out, "failure-metrics.jsonl"))[0].root_cause_category).toBe("paid_blocked");
  });
  test("no administered pages is a failure, never a hardcoded fallback", async () => {
    const w = ws(); const r = await I.run(w, { discover: async () => ({ pages: [] }), now: T0 });
    expect(r).toMatchObject([{ step: "discover:pages", ok: false, kind: "discover", landed: 0 }]); expect(existsSync(I.registryPath(w))).toBe(false);
  });
});
