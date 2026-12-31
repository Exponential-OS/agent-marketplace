import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as M from "../scripts/loops/metrics-learning";
import * as C from "../scripts/loops/comments";
import { loopPaths, readJsonl } from "../scripts/loops/core";
import { assertSurface } from "../scripts/loops/provenance";
import { finalizeRun } from "../scripts/loops/guard";

const ws = () => { const w = mkdtempSync(join(tmpdir(), "surface-")); mkdirSync(join(w, "brand-amplification"), { recursive: true }); return w; };
const T0 = new Date("2026-12-31T04:00:00Z");

test("LinkedIn-only route is never used to collect other platforms' metrics", async () => {
  const w = ws(); const bad: string[] = [];
  const res = await M.run(w, { now: T0, collector: async (s, route) => {
    if (route !== "linkedin-community") return { records: [] };
    if (s !== "linkedin") bad.push(s);
    return { records: [{ post_url: "", hook: "a", metrics: { impressions: 100 } }] };
  } });
  expect(bad).toEqual([]);
  expect(res.find(r => r.step === "stats:linkedin")).toMatchObject({ ok: true, landed: 1 });
  expect(res.find(r => r.step === "stats:facebook")).toMatchObject({ ok: false, landed: 0 });
  expect(readJsonl(join(loopPaths(w, M.NAME).out, "post-stats.jsonl")).map(r => r.surface)).toEqual(["linkedin"]);
  const f = finalizeRun(w, { "metrics-learning": res }, { runId: "surface", now: T0, dryRun: true });
  expect(f.exit_code).toBe(1);
  expect(f.alerts).toHaveLength(1);
});

test("mismatched post URLs are rejected before metrics or comments are written", async () => {
  const w = ws();
  const url = "https://www.linkedin.com/feed/update/urn:li:activity:1/";
  const m = await M.run(w, { now: T0, collector: async () => ({ records: [{ post_url: url, metrics: { impressions: 5 } }] }) });
  expect(m.find(r => r.step === "stats:x")).toMatchObject({ ok: false, landed: 0 });
  expect(readJsonl(join(loopPaths(w, M.NAME).out, "post-stats.jsonl")).every(r => r.surface === "linkedin")).toBe(true);
  const w2 = ws();
  const c = await C.run(w2, { now: T0, collector: async () => ({ records: [{ comment_id: "1", post_url: url, replied: true, is_own: true }] }) });
  expect(c.find(r => r.step === "comments:x")).toMatchObject({ ok: false, landed: 0 });
  expect(readJsonl(join(loopPaths(w2, C.NAME).out, "comments-seen.jsonl")).every(r => r.surface === "linkedin")).toBe(true);
});

test("collector must declare the platform it actually read", () => {
  const recs = [{ post_url: "", metrics: {} }];
  expect(() => assertSurface(recs, "x", { records: recs })).toThrow();
  expect(() => assertSurface(recs, "x", { source_surface: "linkedin", records: recs })).toThrow();
  expect(() => assertSurface([{ post_url: "", surface: "linkedin" }], "x")).toThrow();
  expect(() => assertSurface(recs, "linkedin", { source_surface: "linkedin", records: recs })).not.toThrow();
  expect(() => assertSurface([{ post_url: "https://example.substack.com/p/a" }], "substack", { source_surface: "substack" })).not.toThrow();
});

test("learning keeps different posts without URLs separate", () => {
  const rows = [1,2,3].map(i => ({ surface: "linkedin", post_url: "", hook: "post " + i, format: "text", engagement_rate: i }));
  const l = M.learn(rows) as Record<string, { posts: number }>;
  expect(l.linkedin.posts).toBe(3);
});
