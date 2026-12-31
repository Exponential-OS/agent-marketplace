// R14.10 wiring: the loops and the runner cannot report success on empty or unverified results.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as M from "../scripts/loops/metrics-learning";
import * as C from "../scripts/loops/comments";
import * as I from "../scripts/loops/company-invites";
import { loopPaths } from "../scripts/loops/core";
import { finalizeRun } from "../scripts/loops/guard";
import { evaluate } from "../rules/no-silent-success-gate/handler";

const T0 = new Date("2026-12-29T15:00:00Z");
const ws = () => { const w = mkdtempSync(join(tmpdir(), "nss-")); mkdirSync(join(w, "brand-amplification"), { recursive: true }); return w; };
const jl = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const rec = (u: string) => ({ post_url: u, metrics: { impressions: 100, likes: 5, comments: 1, shares: 0 } });

describe("R14.10 metrics-learning: 0 landed is a failure, not ok:true", () => {
  test("empty records on every route: every step ok:false with the collector's own reason, nothing marked done, still due", async () => {
    const w = ws(); const collector: M.Collector = async () => ({ records: [], error: "no active X connection" } as any);
    const res = await M.run(w, { collector, now: T0 });
    expect(res.length).toBe(7);
    for (const r of res) expect(r).toMatchObject({ ok: false, kind: "collect", landed: 0 });
    expect(String(res[0].reason)).toContain("no active X connection");
    expect(M.anyDue(loopPaths(w, M.NAME), new Date(T0.getTime() + 60_000))).toBe(true); // retried next run, not parked for 6h
    expect(jl(join(loopPaths(w, M.NAME).out, "failure-metrics.jsonl")).some((m) => m.root_cause_category === "empty_result")).toBe(true);
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
  test("real rows land with a receipt: ok:true carries landed>0 and receipt_ok", async () => {
    const w = ws(); const res = await M.run(w, { collector: async () => ({ records: [rec("u1"), rec("u2")] }), now: T0 });
    expect(res.filter((r) => r.kind === "collect").every((r) => r.ok === true && r.landed === 2 && r.receipt_ok === true)).toBe(true);
    expect(evaluate({ steps: res }).verdict).toBe("PASS");
  });
  test("a surface with data and others empty: only the empty ones fail", async () => {
    const w = ws(); const res = await M.run(w, { collector: async (s) => ({ records: s === "linkedin" ? [rec("u1")] : [] }), now: T0 });
    expect(res.find((r) => r.step === "stats:linkedin")).toMatchObject({ ok: true, landed: 1 });
    expect(res.find((r) => r.step === "stats:x")).toMatchObject({ ok: false });
  });
});

describe("R14.10 comments: an unconfirmable item is flagged, the loop continues", () => {
  const comment = (id: string, surface = "reddit") => ({ comment_id: id, post_url: "p", text: "hi", comment_ts: id, replied: false, is_own: false });
  test("reddit comment_state unsupported on every route: item skipped + flagged, next item still processed, step ok:false", async () => {
    const w = ws(); const calls: string[] = [];
    const exec: C.Executor = {
      async like(c) { calls.push(`like:${c.comment_id}`); },
      async reply() {},
      async state(c) { if (c.surface === "reddit") throw new Error("no route could comment_state (state:reddit:ocawhen)"); return { liked: calls.includes(`like:${c.comment_id}`), ourReply: false }; },
    };
    const collector = async (s: string) => ({ records: s === "reddit" ? [comment("1")] : s === "linkedin" ? [comment("2")] : [] });
    const res = await C.run(w, { collector, executor: exec, live: true, now: T0 });
    const act = res.find((r) => r.step === "actions")!;
    expect(act).toMatchObject({ ok: false, kind: "action", flagged: ["reddit:1"] });
    expect(calls).toEqual(["like:2"]); // linkedin item was still liked after the reddit item was skipped
    expect(res.some((r) => r.kind === "halt")).toBe(false);
    const pend = jl(join(loopPaths(w, C.NAME).out, "pending-owner-decision.jsonl"));
    expect(pend.find((p) => p.comment_id === "1")).toMatchObject({ status: "unconfirmable" });
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
  test("reddit t1_ prefix and bare id are one comment (one like, not two)", async () => {
    const w = ws();
    const collector = async (s: string) => ({ records: s === "reddit" ? [comment("t1_ocawhen"), comment("ocawhen")] : [] });
    const res = await C.run(w, { collector, now: T0 });
    expect(jl(join(loopPaths(w, C.NAME).out, "dry-run-actions.jsonl")).filter((a) => a.kind === "like")).toHaveLength(1);
    expect(res.find((r) => r.step === "actions")).toMatchObject({ attempted: 1, confirmed: 1, dry_run: true });
  });
  test("collection that lands 0 on a surface fails that step (no 0===0 receipt)", async () => {
    const w = ws(); const res = await C.run(w, { collector: async () => ({ records: [] }), now: T0 });
    expect(res.filter((r) => r.kind === "collect").every((r) => r.ok === false)).toBe(true);
  });
});

describe("R14.10 company-invites: discovery failure is loud and says what the registry still holds", () => {
  test("no route lists pages: ok:false kind:discover with reasons and registry_known_pages", async () => {
    const w = ws(); const rp = I.registryPath(w);
    await Bun.write(rp, JSON.stringify({ companies: [{ company_id: "1" }, { company_id: "2" }, { company_id: "3" }] }));
    const res = await I.run(w, { discover: async () => { throw new Error("route composio: unsupported"); }, now: T0 });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ step: "discover:pages", ok: false, kind: "discover", landed: 0, registry_known_pages: 3 });
    expect(String(res[0].reason)).toContain("unsupported");
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
  test("successful discovery then dry-run plan passes the gate", async () => {
    const w = ws(); const res = await I.run(w, { discover: async () => ({ pages: [{ company_id: "9", name: "P", credits_remaining: 0 }] }), now: T0 });
    expect(res[0]).toMatchObject({ step: "discover:pages", ok: true, kind: "discover", landed: 1, receipt_ok: true });
    expect(evaluate({ steps: res }).verdict).toBe("PASS");
  });
});

describe("R14.10 runner: exit code, ALERT line, one summary line per run", () => {
  const good = { "metrics-learning": [{ step: "stats:linkedin", ok: true, kind: "collect", landed: 4, receipt_ok: true }] };
  test("clean run: exit 0, exactly one summary line, no ALERT", () => {
    const w = ws(); const f = finalizeRun(w, good as any, { runId: "r1", now: T0, dryRun: true });
    expect(f.exit_code).toBe(0);
    const lines = jl(join(w, "brand-amplification", "brand-action-log.jsonl"));
    expect(lines.map((l) => l.action)).toEqual(["loop-run-summary"]); expect(lines[0]).toMatchObject({ ok: true, dry_run: true, actor: "xos-bae-loops" });
  });
  test("empty step: exit 1, summary + ALERT lines naming the loop, rule and surface to the morning brief", () => {
    const w = ws(); const bad = { ...good, comments: [{ step: "comments:reddit", ok: false, kind: "collect", landed: 0, reason: "composio: returned 0 records" }] };
    const f = finalizeRun(w, bad as any, { runId: "r2", now: T0, dryRun: false });
    expect(f.exit_code).toBe(1); expect(f.failed_loops).toEqual(["comments"]);
    const lines = jl(join(w, "brand-amplification", "brand-action-log.jsonl"));
    expect(lines.map((l) => l.action)).toEqual(["loop-run-summary", "ALERT"]);
    expect(lines[1]).toMatchObject({ loop: "comments", rule: "R14.10", severity: "alert", surface_to: "brand-management-bot-morning-brief" });
    expect(String(lines[1].summary)).toContain("returned 0 records");
  });
  test("a loop that was due but returned no steps, and ok:true with landed 0, both exit 1", () => {
    const w = ws();
    expect(finalizeRun(w, { a: [] }, { runId: "r3", now: T0, dryRun: true }).exit_code).toBe(1);
    expect(finalizeRun(w, { a: [{ step: "s", ok: true, kind: "collect", landed: 0, receipt_ok: true }] } as any, { runId: "r4", now: T0, dryRun: true }).exit_code).toBe(1);
  });
  test("not_due skip passes; unwritable brain log fails closed (exit 1)", () => {
    const w = ws();
    expect(finalizeRun(w, { a: [{ step: "loop", ok: true, kind: "skipped", skipped: "not_due" }] } as any, { runId: "r5", now: T0, dryRun: true }).exit_code).toBe(0);
    expect(() => finalizeRun(w, good as any, { runId: "r6", now: T0, dryRun: true, log: "/dev/null/x/log.jsonl" })).toThrow();
  });
  test("BAE_BRAIN_LOG redirects the log", () => {
    const w = ws(); const log = join(w, "elsewhere.jsonl");
    finalizeRun(w, good as any, { runId: "r7", now: T0, dryRun: true, log });
    expect(jl(log)).toHaveLength(1);
  });
});

describe("R14.10 lock-skipped runs and headless env", () => {
  test("a run skipped because the lock is held is a failure, not a success", () => {
    const { skippedStep } = require("../scripts/loops/core");
    expect(evaluate({ steps: [skippedStep("not_due")] }).verdict).toBe("PASS");
    expect(evaluate({ steps: [skippedStep("locked")] }).verdict).toBe("BLOCK");
  });
});
