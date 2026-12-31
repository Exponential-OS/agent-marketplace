// Loop 3 discovery from the operator's own LinkedIn profile (Anand, 2026-12-29: "company pages are on my profile").
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as I from "../scripts/loops/company-invites";
import { loopPaths } from "../scripts/loops/core";
import { liveInviteExecutor, type Runner } from "../scripts/loops/live";
import { PROFILE_TOOLS, parseProfile, reconcileProfile } from "../scripts/loops/company-profile";
import { evaluate } from "../rules/no-silent-success-gate/handler";
import { finalizeRun } from "../scripts/loops/guard";

const T0 = new Date("2026-12-29T15:00:00Z");
const REG = {
  schema_version: "1.0.0", owner_agent: "marketing-follower-agent",
  companies: [
    { company_id: "82370463", name: "The Why Kid", slug: "thewhykid", status: "active", credits_remaining: 3, total_invited_tracked: 509, notes: "keep" },
    { company_id: "143089225", name: "Exponential OS", slug: "exponentialos", status: "active", credits_remaining: 0, total_invited_tracked: 477 },
    { company_id: "82353013", name: "The Why Man", slug: "thewhyman", status: "active", credits_remaining: 0, total_invited_tracked: 510 },
  ],
  excluded_company_ids: [{ company_id: "92582482", reason: "no access" }],
  run_history: ["82370463", "143089225", "82353013"].map((id) => ({ date: "2026-11-25", company_id: id, invited: 200, verified: "toast" })),
};
const PROFILE = [
  { name: "Exponential OS", role: "Founder & Principal Architect", company_id: null },
  { name: "Google", role: "Senior Software Engineering Manager", company_id: null },
  { name: "AI Fund", role: "Engineer in Residence", company_id: "99999999" },
];
function ws(reg: unknown = REG) {
  const w = mkdtempSync(join(tmpdir(), "cpd-")); mkdirSync(join(w, "brand-amplification"), { recursive: true });
  if (reg) writeFileSync(I.registryPath(w), JSON.stringify(reg));
  mkdirSync(join(w, "network", "people"), { recursive: true });
  for (let i = 0; i < 5; i++) writeFileSync(join(w, "network", "people", `p${i}.json`), JSON.stringify({ linkedin: `https://www.linkedin.com/in/p${i}` }));
  return w;
}
const adminDown = async () => { throw new Error("route: unsupported"); };
const reg = (w: string) => JSON.parse(readFileSync(I.registryPath(w), "utf8"));
const jl = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

describe("profile discovery, admin-list routes unsupported", () => {
  test("lands >0 pages, merges with the 3 known pages, preserves registry data and credits", async () => {
    const w = ws(); const res = await I.run(w, { discover: adminDown, profile: async () => PROFILE, now: T0 });
    expect(res.find((r) => r.step === "discover:pages")).toMatchObject({ ok: true, kind: "discover", route: "profile", landed: 5, receipt_ok: true });
    expect(res.find((r) => r.step === "discover:profile")).toMatchObject({ ok: true, landed: 3, landed_counted_in: "discover:pages", receipt_ok: true });
    const r = reg(w);
    expect(r.companies.map((c: any) => c.company_id).sort()).toEqual(["143089225", "82353013", "82370463"]);
    expect(r.companies.find((c: any) => c.company_id === "82370463")).toMatchObject({ credits_remaining: 3, notes: "keep", total_invited_tracked: 509 });
    expect(r.run_history).toHaveLength(3); expect(r.excluded_company_ids).toHaveLength(1);
    expect(r.companies.find((c: any) => c.company_id === "143089225")).toMatchObject({ discovery_sources: ["profile"], profile_match: "name", admin_verified: true });
    expect(evaluate({ steps: res }).verdict).toBe("PASS");
  });
  test("a profile page that cannot be confirmed as admin is kept, flagged unverified, id never invented", async () => {
    const w = ws(); await I.run(w, { discover: adminDown, profile: async () => PROFILE, now: T0 });
    const u = reg(w).unverified_profile_pages;
    expect(u.map((x: any) => x.name).sort()).toEqual(["AI Fund", "Google"]);
    expect(u.find((x: any) => x.name === "Google")).toMatchObject({ company_id: null, admin_verified: false, status: "unverified", source: "profile" });
    expect(u.find((x: any) => x.name === "AI Fund").company_id).toBe("99999999"); // only because the profile supplied it
    expect(reg(w).companies.some((c: any) => c.name === "Google" || c.company_id === "99999999")).toBe(false);
  });
  test("never plans or sends invites for unverified pages; verified pages are bounded by their own credits", async () => {
    const w = ws(); const res = await I.run(w, { discover: adminDown, profile: async () => PROFILE, now: T0 });
    const steps = res.filter((r) => String(r.step).startsWith("invite:"));
    expect(steps.map((s) => s.company_id).sort()).toEqual(["143089225", "82353013", "82370463"]);
    expect(steps.find((s) => s.company_id === "82370463")).toMatchObject({ planned: 3, dry_run: true });
    const planned = jl(join(loopPaths(w, I.NAME).out, "dry-run-actions.jsonl")).map((a) => a.company_id);
    expect(planned.every((id) => ["82370463", "143089225", "82353013"].includes(id))).toBe(true);
    expect(JSON.stringify(res)).not.toContain("99999999\",\"name\":\"AI Fund\",\"credits");
  });
  test("a registry page with NO recorded admin invites is not eligible even if the profile names it", async () => {
    const r2 = { ...REG, run_history: REG.run_history.filter((h) => h.company_id !== "82353013") };
    const w = ws(r2); const res = await I.run(w, { discover: adminDown, profile: async () => [{ name: "The Why Man" }], now: T0 });
    expect(res.some((r) => r.company_id === "82353013")).toBe(false);
    expect(reg(w).companies.find((c: any) => c.company_id === "82353013")).toMatchObject({ admin_verified: false });
  });
  test("no profile and no admin routes on an empty registry: still a loud failure, nothing written", async () => {
    const w = ws(null); const res = await I.run(w, { discover: adminDown, profile: async () => { throw new Error("session expired"); }, now: T0 });
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ step: "discover:pages", ok: false, landed: 0 });
    expect(String(res[0].reason)).toContain("profile: ");
    expect(existsSync(I.registryPath(w))).toBe(false);
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
});

describe("profile read failure is visible, not hidden by registry data", () => {
  test("both fail with 3 known registry pages: loud failure naming the profile error and registry_known_pages", async () => {
    const w = ws(); const res = await I.run(w, { discover: adminDown, profile: async () => { throw new Error("linkedin session expired"); }, now: T0 });
    expect(res[0]).toMatchObject({ ok: false, landed: 0, registry_known_pages: 3 });
    expect(String(res[0].reason)).toContain("linkedin session expired");
    expect(res.some((r) => String(r.step).startsWith("invite:"))).toBe(false);
  });
  test("admin list works but the profile read fails: that step is ok:false, run BLOCKs, admin pages still handled", async () => {
    const w = ws();
    const res = await I.run(w, { discover: async () => ({ pages: [{ company_id: "82370463", name: "The Why Kid", credits_remaining: 2 }] }), profile: async () => { throw new Error("profile boom"); }, now: T0 });
    expect(res.find((r) => r.step === "discover:profile")).toMatchObject({ ok: false, kind: "discover", landed: 0 });
    expect(String(res.find((r) => r.step === "discover:profile")!.reason)).toContain("profile boom");
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
    expect(jl(join(loopPaths(w, I.NAME).out, "failure-metrics.jsonl")).some((m) => m.step === "discover:profile")).toBe(true);
  });
  test("profile read returning 0 pages is a failure", () => {
    expect(() => parseProfile({ ok: true, pages: [] })).toThrow();
    expect(() => parseProfile({ ok: false, reason: "unsupported" })).toThrow();
  });
});

describe("pure reconcile + parse", () => {
  test("parseProfile never invents ids: non-numeric ids become null, duplicates collapse", () => {
    const p = parseProfile({ ok: true, pages: [{ name: "A", company_id: "acme" }, { name: "a", company_id: "123456" }, { name: "B", company_id: 7 }, { name: "C", company_id: "1234567" }] });
    expect(p.map((x) => [x.name, x.company_id])).toEqual([["A", null], ["B", null], ["C", "1234567"]]);
  });
  test("reconcile keeps earlier unverified entries (never silently dropped) and refreshes last_seen", () => {
    const first = reconcileProfile(REG, new Set(), [{ name: "Google" }], T0).registry;
    const later = new Date("2026-12-30T00:00:00Z");
    const again = reconcileProfile(first, new Set(), [{ name: "Schwab" }], later).registry;
    expect(again.unverified_profile_pages.map((u: any) => u.name)).toEqual(["Google", "Schwab"]);
    const third = reconcileProfile(again, new Set(), [{ name: "Google" }], later).registry;
    expect(third.unverified_profile_pages.find((u: any) => u.name === "Google")).toMatchObject({ first_seen_at: T0.toISOString(), last_seen_at: later.toISOString() });
  });
  test("an admin-list hit verifies a page even without run_history", () => {
    const r = reconcileProfile({ companies: [{ company_id: "5", name: "N", status: "active" }] }, new Set(["5"]), null, T0);
    expect(r.eligible.map((p) => p.company_id)).toEqual(["5"]);
  });
});

describe("live profile reader", () => {
  test("is restricted to get_person_profile only and targets the operator username", async () => {
    let tools = ""; let prompt = "";
    const runner: Runner = async (pr, t) => { prompt = pr; tools = t; return { ok: true, pages: [{ name: "Exponential OS" }] }; };
    const ex = liveInviteExecutor({ p: loopPaths(ws(), "company-invites"), runId: "r", now: T0, runner });
    expect((await ex.discoverProfile()).map((x) => x.name)).toEqual(["Exponential OS"]);
    expect(tools).toBe(PROFILE_TOOLS); expect(tools).not.toContain("*"); expect(prompt).toContain("thewhyman");
  });
});

describe("profile first, admin routes only as fallback", () => {
  test("profile read OK: no admin-list route is called at all", async () => {
    const w = ws(); const called: string[] = [];
    const res = await I.run(w, { discover: async (r) => { called.push(r); throw new Error("x"); }, profile: async () => PROFILE, now: T0 });
    expect(called).toEqual([]);
    expect(res.find((r) => r.step === "discover:pages")).toMatchObject({ ok: true, route: "profile" });
  });
  test("profile fails: falls back composio, then ligosocial, then browser, in that order, never linkedin-community", async () => {
    const w = ws(); const called: string[] = [];
    const res = await I.run(w, { discover: async (r) => { called.push(r); if (r !== "browser") throw new Error(`${r} unsupported`); return { pages: [{ company_id: "82370463", name: "The Why Kid", credits_remaining: 2 }] }; }, profile: async () => { throw new Error("profile boom"); }, now: T0 });
    expect(called).toEqual(["composio", "ligosocial", "browser"]);
    expect(res.find((r) => r.step === "discover:pages")).toMatchObject({ ok: true, route: "browser", profile_unavailable_fallback_used: "profile boom" });
  });
  test("profile failure is recorded visibly even when a fallback succeeds", async () => {
    const w = ws();
    const res = await I.run(w, { discover: async () => ({ pages: [{ company_id: "82370463", name: "The Why Kid", credits_remaining: 2 }] }), profile: async () => { throw new Error("profile boom"); }, now: T0 });
    const ps = res.find((r) => r.step === "discover:profile")!;
    expect(ps).toMatchObject({ ok: false, landed: 0 }); expect(String(ps.reason)).toContain("fell back to composio");
    expect(jl(join(loopPaths(w, I.NAME).out, "failure-metrics.jsonl")).some((m) => m.step === "discover:profile")).toBe(true);
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
  test("profile fails and every fallback fails: loud failure with 0 landed", async () => {
    const w = ws(); const res = await I.run(w, { discover: adminDown, profile: async () => { throw new Error("profile boom"); }, now: T0 });
    expect(res).toHaveLength(1); expect(res[0]).toMatchObject({ ok: false, landed: 0 });
    expect(evaluate({ steps: res }).verdict).toBe("BLOCK");
  });
});

describe("landed count = unique pages, not double counted in the summary", () => {
  const TEN = Array.from({ length: 10 }, (_, i) => ({ name: i === 0 ? "Exponential OS" : `Org ${i}` }));
  test("10 profile pages + 3 registry pages with 1 overlap = 12 landed, and the brain-log line says 12", async () => {
    const w = ws(); const res = await I.run(w, { discover: adminDown, profile: async () => TEN, now: T0 });
    expect(res.find((r) => r.step === "discover:pages")!.landed).toBe(12);
    expect(res.find((r) => r.step === "discover:profile")!.landed).toBe(10);
    const log = join(w, "brain.log.jsonl");
    finalizeRun(w, { "company-invites": res as any }, { runId: "r1", dryRun: true, now: T0, log });
    const line = JSON.parse(readFileSync(log, "utf8").split("\n").filter(Boolean)[0]);
    expect(line.summary).toContain(", 12 landed)"); expect(line.summary).not.toContain("22 landed"); expect(line.summary).not.toContain("20 landed");
  });
  test("other loops still sum landed across their steps", () => {
    const w = ws(); const log = join(w, "b.jsonl");
    const steps: any[] = [{ step: "a", ok: true, kind: "collect", landed: 4, receipt_ok: true }, { step: "b", ok: true, kind: "collect", landed: 3, receipt_ok: true }];
    finalizeRun(w, { other: steps }, { runId: "r2", dryRun: true, now: T0, log });
    expect(JSON.parse(readFileSync(log, "utf8").split("\n").filter(Boolean)[0]).summary).toContain("7 landed");
  });
});
