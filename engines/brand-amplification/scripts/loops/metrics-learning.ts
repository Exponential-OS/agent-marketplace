// Loop 1: Metrics & Learning. READ-ONLY. Collects post metrics per surface, enhances them
// (derived engagement rate), learns what works / what does not, and writes the learnings back
// to the brain so BAE and later campaigns can read them.
//   post-stats.jsonl                      raw + enhanced rows (this loop's output dir)
//   signals/performance-history.jsonl     append-only brain history (one row per enhanced post)
//   signals/performance-learnings.json    latest learnings: per surface + per dimension working / not_working
import { join } from "node:path";
import { existsSync } from "node:fs";
import { ROUTE_TOOLS } from "./live";
import { assertRouteSupportsSurface, assertSurface, provenanceInstruction } from "./provenance";

import { SURFACES, HaltError, assertNonEmpty, skippedStep, acquireLock, appendJsonl, files, headlessJson, isDue, loopPaths, markDone, readJsonl, recordFailure, recordReceipt, releaseLock, rejectWriteActions, tryRoutes, writeAtomic, fail, type LoopPaths, type Route } from "./core";

export const NAME = "metrics-learning";
export const STEP_EVERY_HOURS = 6;
export const stepsFor = () => SURFACES.map((s) => ({ id: `stats:${s}`, surface: s as string }));

export type Collector = (surface: string, route: Route, runId: string) => Promise<{ records: Record<string, unknown>[] }>;

type Metrics = Record<string, number>;
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : 0);
/** Enhance: engagement_rate = (likes+comments+shares+reposts) / impressions, when impressions is known. */
export function enhance(rec: Record<string, unknown>): Record<string, unknown> {
  const m = (rec.metrics ?? {}) as Metrics;
  const eng = n(m.likes) + n(m.comments) + n(m.shares) + n(m.reposts);
  const imp = n(m.impressions);
  return { ...rec, engagement: eng, engagement_rate: imp > 0 ? +(eng / imp).toFixed(5) : null };
}

export function validateStats(records: unknown): Record<string, unknown>[] {
  const rs = rejectWriteActions(records);
  for (const r of rs) if (typeof r.post_url !== "string" || typeof r.metrics !== "object" || r.metrics === null) throw fail("stats record needs post_url, metrics", "schema");
  return rs;
}

const DIMENSIONS = ["format", "pillar", "hook", "topic", "posting_hour"] as const;
const score = (r: Record<string, unknown>) => (typeof r.engagement_rate === "number" ? r.engagement_rate : n(r.engagement));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Learn: per surface, per dimension value, compare mean score to the surface mean. >=1.25x working, <=0.75x not_working. Min 3 samples. */
export function learn(rows: Record<string, unknown>[], minSamples = 3) {
  const latest = new Map<string, Record<string, unknown>>(); // newest collected row per post wins
  for (const r of rows) latest.set(`${r.surface}:${r.post_url || `hook=${r.hook ?? ""}|${r.posted_at ?? ""}`}`, r);
  const bySurface = new Map<string, Record<string, unknown>[]>();
  for (const r of latest.values()) bySurface.set(String(r.surface), [...(bySurface.get(String(r.surface)) ?? []), r]);
  const out: Record<string, unknown> = {};
  for (const [surface, rs] of bySurface) {
    const base = mean(rs.map(score));
    const working: unknown[] = []; const not_working: unknown[] = [];
    for (const dim of DIMENSIONS) {
      const groups = new Map<string, number[]>();
      for (const r of rs) { const v = r[dim]; if (v !== undefined && v !== null && v !== "") groups.set(String(v), [...(groups.get(String(v)) ?? []), score(r)]); }
      for (const [value, xs] of groups) {
        if (xs.length < minSamples || base === 0) continue;
        const ratio = mean(xs) / base;
        const row = { dimension: dim, value, samples: xs.length, lift_vs_surface_mean: +ratio.toFixed(2) };
        if (ratio >= 1.25) working.push(row); else if (ratio <= 0.75) not_working.push(row);
      }
    }
    const top = [...rs].sort((a, b) => score(b) - score(a))[0];
    out[surface] = { posts: rs.length, mean_score: +base.toFixed(5), working, not_working, top_post: top?.post_url ?? null };
  }
  return out;
}

export interface Deps { collector?: Collector; now?: Date }
/** Route-specific read hints. Verified 2026-12-29: linkedin-community get_person_profile(sections="posts") returns each post with impressions and reactions. */
const ROUTE_HINT: Partial<Record<Route, string>> = {
  "linkedin-community": "For linkedin use get_person_profile with linkedin_username=thewhyman and sections=posts; each post shows its impressions, reactions, comments and reposts.",
};
export const defaultCollector: Collector = async (surface, route, runId) => { assertRouteSupportsSurface(surface, route); const raw = await headlessJson(`You are the BAE metrics collector (READ-ONLY). Route: ${route}. ${ROUTE_HINT[route] ?? ""} Collect post statistics for the operator's recent and old posts on ${surface}. ${provenanceInstruction(surface)}  NEVER post, reply, comment, like, DM, invite or publish. If you cannot read real numbers, output {"records":[],"error":"<why>"} and do not invent any. Output ONLY JSON {"source_surface":"","records":[{"post_url":"","metrics":{"impressions":0,"likes":0,"comments":0,"shares":0},"format":"","pillar":"","hook":"","topic":"","posted_at":""}]}. run_id=${runId}`, ROUTE_TOOLS[route]) as Record<string, unknown>; if (Array.isArray(raw.records) && raw.records.length) assertSurface(raw.records as Record<string, unknown>[], surface, raw); return raw as { records: Record<string, unknown>[] }; };

export function anyDue(p: LoopPaths, now: Date) { return stepsFor().some((s) => isDue(p, s.id, STEP_EVERY_HOURS, now)); }

export async function run(workspace: string, deps: Deps = {}, stateDir?: string) {
  const p = loopPaths(workspace, NAME, stateDir); const now = deps.now ?? new Date(); const collector = deps.collector ?? defaultCollector;
  if (!acquireLock(p, now)) return [skippedStep("locked")];
  const f = files(p); const statsLog = join(p.out, "post-stats.jsonl");
  const history = join(workspace, "brand-amplification", "signals", "performance-history.jsonl");
  const learnings = join(workspace, "brand-amplification", "signals", "performance-learnings.json");
  const runId = `${NAME}-${now.toISOString().replace(/[:.]/g, "")}`; const results: Record<string, unknown>[] = [];
  try {
    for (const s of stepsFor().filter((x) => isDue(p, x.id, STEP_EVERY_HOURS, now))) {
      const got = await tryRoutes(p, runId, s.id, `stats collection on ${s.surface}`, now, async (route) => {
        assertRouteSupportsSurface(s.surface, route); const raw = await collector(s.surface, route, runId); assertNonEmpty(raw as Record<string, unknown>, "records", `${route} stats collector`);
        const checked = validateStats(raw.records); assertSurface(checked, s.surface);
        const recs = checked
          .map(enhance).map((r) => ({ ...r, surface: s.surface, run_id: runId, route, collected_at: now.toISOString() }));
        const before = readJsonl(statsLog).filter((r) => r.run_id === runId && r.surface === s.surface).length;
        appendJsonl(statsLog, recs); appendJsonl(history, recs);
        // RECEIPT: re-read both sinks; no receipt => stop the loop, no learning from unconfirmed data.
        const landed = readJsonl(statsLog).filter((r) => r.run_id === runId && r.surface === s.surface).length - before;
        const inHistory = readJsonl(history).filter((r) => r.run_id === runId && r.surface === s.surface).length;
        const ok = recs.length > 0 && landed === recs.length && inHistory === recs.length; // R14.10: 0 === 0 is not a receipt
        recordReceipt(p, { run_id: runId, step: s.id, route, expected: recs.length, landed, history_landed: inHistory, ok }, now);
        if (!ok) { recordFailure(p, runId, s.id, route, `receipt for ${s.id}`, fail(`expected ${recs.length} landed ${landed}/${inHistory}`, "receipt_mismatch"), now); throw new HaltError(`no receipt for ${s.id}`); }
        return recs.length;
      });
      if (got.ok) { markDone(p, s.id, now); results.push({ step: s.id, ok: true, kind: "collect", route: got.route, landed: got.value, receipt_ok: true }); }
      else results.push({ step: s.id, ok: false, kind: "collect", landed: 0, reason: got.errors.join(" | ").slice(0, 600) });
    }
    // Learn from everything collected so far, then write back to the brain with a receipt.
    const all = readJsonl(statsLog);
    if (all.length && results.some((r) => r.kind === "collect" && r.ok === true)) { // only re-learn when this run landed fresh rows
      const body = { generated_at: now.toISOString(), run_id: runId, by: "bae background loop 1 (metrics-learning)", why: "what is working / not working per surface, for BAE planning", surfaces: learn(all) };
      writeAtomic(learnings, JSON.stringify(body, null, 1) + "\n");
      const wb = existsSync(learnings); recordReceipt(p, { run_id: runId, step: "learn:write-back", ok: wb, surfaces: Object.keys(body.surfaces).length }, now);
      results.push({ step: "learn:write-back", ok: wb, kind: "learn", receipt_ok: wb });
    }
    return results;
  } catch (e) { results.push({ step: "halt", ok: false, kind: "halt", halted: String((e as Error).message) }); return results; }
  finally { releaseLock(p); }
}
