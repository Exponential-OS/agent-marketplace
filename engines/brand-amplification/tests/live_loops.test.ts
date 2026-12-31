import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopPaths, readJsonl } from "../scripts/loops/core";
import * as C from "../scripts/loops/comments";
import * as I from "../scripts/loops/company-invites";
import { liveCommentExecutor, liveInviteExecutor, CAPABILITY, discoverCapable, type Runner } from "../scripts/loops/live";
import { makeDrafter, approve, runJury } from "../scripts/loops/drafter";

const ws = () => { const w = mkdtempSync(join(tmpdir(), "bae-live-")); mkdirSync(join(w, "brand-amplification"), { recursive: true }); return w; };
const T0 = new Date("2026-12-22T10:00:00Z");
const cm = (id: string, extra: Record<string, unknown> = {}): C.Comment => ({ surface: "linkedin", comment_id: id, post_url: "https://linkedin.com/p/1", replied: false, text: "great post", ...extra });
const ctx = (w: string, runner: Runner) => ({ p: loopPaths(w, "comments"), runId: "r1", now: T0, runner });

describe("live executors: routing", () => {
  test("linkedin-community is declared incapable of every loop 2/3 action", () => {
    expect(Object.values(CAPABILITY["linkedin-community"]).some(Boolean)).toBe(false);
  });
  test("composio first; falls to ligosocial when composio fails; linkedin-community never called", async () => {
    const w = ws(); const seen: string[] = [];
    const runner: Runner = async (_p, tools) => { seen.push(tools); if (tools.includes("composio")) throw new Error("401 not connected"); return { ok: true, liked: true }; };
    await liveCommentExecutor(ctx(w, runner)).like(cm("a"));
    expect(seen).toHaveLength(2); expect(seen[1]).toContain("ligosocial"); expect(seen.some((t) => t.includes("linkedin-community"))).toBe(false);
    const m = readJsonl(join(loopPaths(w, "comments").out, "failure-metrics.jsonl"));
    expect(m.some((x) => x.route === "linkedin-community" && x.root_cause_category === "tool_unavailable")).toBe(true);
    expect(m.some((x) => x.route === "composio" && x.root_cause_category === "auth")).toBe(true);
  });
  test("browser is last resort", async () => {
    const w = ws(); const seen: string[] = [];
    const runner: Runner = async (_p, tools) => { seen.push(tools); if (!tools.includes("chrome-devtools")) throw new Error("boom"); return { ok: true, liked: true }; };
    await liveCommentExecutor(ctx(w, runner)).like(cm("a"));
    expect(seen[seen.length - 1]).toContain("chrome-devtools");
  });
  test("reply prompt carries the exact text and forbids plain-text mentions; all routes failing throws", async () => {
    const w = ws(); let prompt = "";
    const ok: Runner = async (p) => { prompt = p; return { ok: true, posted: true }; };
    await liveCommentExecutor(ctx(w, ok)).reply(cm("a"), { surface: "linkedin", comment_id: "a", text: "Thanks @[Ann Lee]!", mentions: [{ name: "Ann Lee", url: "https://www.linkedin.com/in/ann" }] });
    expect(prompt).toContain("<<<Thanks @[Ann Lee]!>>>"); expect(prompt).toContain("never post a plain-text @name"); expect(prompt).toContain("mention_unsupported");
    const bad: Runner = async () => ({ ok: false, reason: "mention_unsupported" });
    await expect(liveCommentExecutor(ctx(w, bad)).reply(cm("a"), { surface: "linkedin", comment_id: "a", text: "x" })).rejects.toThrow(/no route could reply/);
  });
  test("state read validates schema", async () => {
    const w = ws();
    expect(await liveCommentExecutor(ctx(w, async () => ({ ok: true, liked: true, our_reply: false }))).state(cm("a"))).toEqual({ liked: true, ourReply: false });
    await expect(liveCommentExecutor(ctx(w, async () => ({ ok: true }))).state(cm("a"))).rejects.toThrow();
  });
  test("invite executor rejects paid tool; credits read is non-negative", async () => {
    const w = ws(); const p = { ...ctx(w, async () => ({ ok: true, invited: 3, tool: "LINKEDIN_OUTBOUND_SEAT", paid: false })), p: loopPaths(w, "company-invites") };
    await expect(liveInviteExecutor(p).invite({ company_id: "1", name: "X", credits_remaining: 5 }, [{ slug: "a", linkedin: "https://linkedin.com/in/a" }])).rejects.toThrow(/paid path rejected/);
    const q = { ...p, runner: (async () => ({ ok: true, credits_remaining: -1 })) as Runner };
    await expect(liveInviteExecutor(q).credits({ company_id: "1", name: "X", credits_remaining: 5 })).rejects.toThrow();
  });
});

describe("loop 2 live end to end with a mock runner (no real surface touched)", () => {
  test("likes live, reply only after exact-text approval, unapproved stays pending, never sent", async () => {
    const w = ws(); const p = loopPaths(w, "comments");
    const calls: string[] = []; let liked = false; let replied = false;
    const runner: Runner = async (prompt) => {
      calls.push(prompt.includes("Like/support") ? "like" : prompt.includes("Post EXACTLY") ? "reply" : "state");
      if (prompt.includes("Like/support")) { liked = true; return { ok: true, liked: true }; }
      if (prompt.includes("Post EXACTLY")) { replied = true; return { ok: true, posted: true }; }
      return { ok: true, liked, our_reply: replied };
    };
    const jury = async () => "PASS fine";
    const drafter = makeDrafter({ draft: async () => ({ text: "Thanks for reading." }), jury });
    const collector = async () => ({ records: [{ comment_id: "c1", post_url: "https://linkedin.com/p/1", replied: false, text: "nice" }] });
    const exec = liveCommentExecutor({ p, runId: "r", now: T0, runner });
    // run 1: liked, draft juried but unapproved => pending, NO reply call
    await C.run(w, { collector, drafter, executor: exec, live: true, now: T0 });
    expect(calls.filter((c) => c === "reply")).toHaveLength(0); expect(calls).toContain("like");
    const pend = readJsonl(join(p.out, "pending-owner-decision.jsonl")); expect(pend[0].draft_text).toBe("Thanks for reading."); expect(pend[0].reasons).toContain("owner_approval_missing_or_text_changed");
    // owner approves the exact text
    expect((await approve(w, "linkedin", "c1")).ok).toBe(true);
    await C.run(w, { collector, drafter, executor: exec, live: true, now: new Date(T0.getTime() + 5 * 3600_000) });
    expect(calls.filter((c) => c === "reply")).toHaveLength(1);
    expect(readJsonl(join(p.out, "sent-ledger.jsonl"))).toHaveLength(1);
    // run 3: no duplicate reply, no duplicate like
    await C.run(w, { collector, drafter, executor: exec, live: true, now: new Date(T0.getTime() + 10 * 3600_000) });
    expect(calls.filter((c) => c === "reply")).toHaveLength(1); expect(calls.filter((c) => c === "like")).toHaveLength(1);
  });
  test("default live (no injected executor) with BAE_LOOP_LIVE semantics but failing routes halts, sends nothing", async () => {
    const w = ws();
    const collector = async () => ({ records: [{ comment_id: "c1", post_url: "u", replied: false }] });
    const r = await C.run(w, { collector, executor: liveCommentExecutor({ p: loopPaths(w, "comments"), runId: "r", now: T0, runner: async () => { throw new Error("down"); } }), live: true, now: T0 });
    expect(r.some((x) => x.step === "actions" && x.ok === false)).toBe(true);
    expect(existsSync(join(loopPaths(w, "comments").out, "sent-ledger.jsonl"))).toBe(false);
  });
});

describe("drafter + jury + approval", () => {
  test("drafter never approves; jury needs both families to pass; one erroring family fails closed", async () => {
    const d = await makeDrafter({ draft: async () => ({ text: "hi" }), jury: async () => "PASS" })(cm("a"));
    expect(d?.owner_approved).toBe(false); expect(d?.jury).toEqual({ verdict: "pass", families: ["openai", "google"] });
    expect((await runJury(cm("a"), "hi", async (f) => (f === "openai" ? "FAIL no" : "PASS"))).verdict).toBe("fail");
    expect((await runJury(cm("a"), "hi", async (f) => { if (f === "google") throw new Error("x"); return "PASS"; })).verdict).toBe("fail");
  });
  test("approve: edit re-runs jury; failed jury writes nothing; edited text voids old sha", async () => {
    const w = ws(); const p = loopPaths(w, "comments"); mkdirSync(p.out, { recursive: true });
    writeFileSync(join(p.out, "drafts.jsonl"), JSON.stringify({ surface: "linkedin", comment_id: "c1", text: "orig", jury: { verdict: "pass", families: ["openai", "google"] } }) + "\n");
    expect((await approve(w, "linkedin", "c1", { text: "edited", jury: async () => "FAIL" })).reason).toBe("jury_failed_on_edited_text");
    expect(readJsonl(join(p.out, "drafts.jsonl"))).toHaveLength(1);
    const r = await approve(w, "linkedin", "c1", { text: "edited", jury: async () => "PASS" });
    expect(r.text_sha).toBe(C.sha("edited"));
    const last = readJsonl(join(p.out, "drafts.jsonl")).pop()!; expect(last.owner_approved).toBe(true); expect(last.approved_text_sha).toBe(C.sha("edited"));
    expect((await approve(w, "linkedin", "nope")).reason).toBe("no_draft_for_comment");
  });
  test("mention gate: unresolved @[Name] stays blocked even when approved", () => {
    const d: C.Draft = { surface: "linkedin", comment_id: "a", text: "hi @[Ann]", jury: { verdict: "pass", families: ["a", "b"] }, owner_approved: true, approved_text_sha: C.sha("hi @[Ann]") };
    expect(C.replyGate(cm("a"), d, false).action).toBe("block");
  });
});

describe("loop 3 live discovery capability (0.68.1)", () => {
  test("ligosocial can discover pages; its credits/invite stay off; linkedin-community stays off", () => {
    expect(CAPABILITY.ligosocial.discover_pages).toBe(true);
    expect(discoverCapable("ligosocial")).toBe(true);
    expect(CAPABILITY.ligosocial.credits).toBe(false);
    expect(CAPABILITY.ligosocial.invite).toBe(false);
    expect(discoverCapable("linkedin-community")).toBe(false);
  });
  test("live Loop 3 tries ligosocial discovery after composio returns no pages", async () => {
    const w = ws(); mkdirSync(join(w, "network", "people"), { recursive: true });
    const routes: string[] = [];
    const runner: Runner = async (prompt, t) => {
      if (prompt.includes("list EVERY")) {
        routes.push(t.includes("composio") ? "composio" : t.includes("ligosocial") ? "ligosocial" : t.includes("linkedin-community") ? "linkedin-community" : "browser");
        if (t.includes("composio")) return { ok: true, pages: [], paid: false };
        return { ok: true, pages: [{ company_id: "9", name: "Pg", credits_remaining: 0 }], paid: false };
      }
      return { ok: true, credits_remaining: 0 };
    };
    const orig = liveInviteExecutor;
    const p = loopPaths(w, "company-invites");
    const ex = orig({ p, runId: "r", now: T0, runner });
    // Drive the same route selection the live loop uses: ROUTE_ORDER filtered by discoverCapable.
    const { ROUTE_ORDER } = await import("../scripts/loops/core");
    let found: unknown[] = [];
    for (const route of ROUTE_ORDER.filter(discoverCapable)) {
      const r = await ex.discover(route);
      if (Array.isArray(r.pages) && r.pages.length) { found = r.pages; break; }
    }
    expect(found).toHaveLength(1);
    expect(routes).toEqual(["composio", "ligosocial"]);
  });
});

describe("loop 3 live end to end with a mock runner", () => {
  test("discovers pages (linkedin-community skipped), spends only fresh credits, verifies drop, never paid", async () => {
    const w = ws(); const p = loopPaths(w, "company-invites"); mkdirSync(join(w, "network", "people"), { recursive: true });
    for (const s of ["a", "b", "c"]) writeFileSync(join(w, "network", "people", `${s}.json`), JSON.stringify({ linkedin: `https://www.linkedin.com/in/${s}` }));
    let credits = 2; const tools: string[] = [];
    const runner: Runner = async (prompt, t) => {
      tools.push(t);
      if (prompt.includes("list EVERY")) return { ok: true, pages: [{ company_id: "9", name: "Pg", credits_remaining: 2 }], paid: false };
      if (prompt.includes("READ-ONLY: read the FREE")) return { ok: true, credits_remaining: credits };
      credits -= 2; return { ok: true, invited: 2, tool: "invite-to-follow", paid: false };
    };
    const ex = liveInviteExecutor({ p, runId: "r", now: T0, runner });
    const res = await I.run(w, { live: true, executor: ex, discover: (route) => ex.discover(route), now: new Date(T0.getTime() + 86400_000) });
    expect(res.find((x) => x.company_id === "9")?.invited).toBe(2);
    expect(readJsonl(join(p.out, "invited-ledger.jsonl"))).toHaveLength(2);
    expect(tools.every((t) => !t.includes("linkedin-community"))).toBe(true);
  });
});
