#!/usr/bin/env bun
/**
 * cadence-gate — playbook R8.1 .. R8.6.
 * Input: { items:[{id, surface, scheduled_at, status, priority_class, depends_on?}], relevance_decisions?, pending?,
 *          floor?, active_surfaces?, reraise_hours?, now }
 */
import { defineGate, F, zoned, type Finding } from "../../lib/gate-kit";

const DEFAULT_FLOOR = 5; // R8.2: playbook weekly LinkedIn minimum.
const DEFAULT_ACTIVE_SURFACES = ["x", "substack_notes", "threads", "instagram"]; // R8.3
const DEFAULT_RERAISE_HOURS = 24; // INTERPRETATION of the playbook's "re-raise" (R8.6): no number given.
const LIVE_STATUSES = new Set(["scheduled", "published"]);
// INTERPRETATION of "Tue/Thu 07:00-09:00 PT": both endpoints inclusive, in minutes of the Pacific day.
const GOLDEN_START_MIN = 7 * 60;
const GOLDEN_END_MIN = 9 * 60;
const GOLDEN_DAYS = new Set(["Tue", "Thu"]);
const DAY_OFFSET: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const DAY_MS = 86400000;

/** Monday (Pacific date) that starts the Mon-Sat week containing the instant; Sunday belongs to the week before it. */
function weekKey(ms: number) {
  const z = zoned(ms);
  return new Date(Date.UTC(z.y, z.m - 1, z.d) - DAY_OFFSET[z.weekday] * DAY_MS).toISOString().slice(0, 10);
}
const isGolden = (ms: number) => {
  const z = zoned(ms);
  const min = z.hour * 60 + z.minute;
  return GOLDEN_DAYS.has(z.weekday) && min >= GOLDEN_START_MIN && min <= GOLDEN_END_MIN;
};

export const gate = defineGate({
  slug: "cadence-gate",
  rules: ["R8.1", "R8.2", "R8.3", "R8.4", "R8.5", "R8.6"],
  remediation: "Move LinkedIn items off Sunday, fill every week to the floor on LinkedIn and each active surface, keep golden slots for brand creation and foundational items, sharpen instead of skipping, and re-raise or resolve pending asks.",
  run(input, ctx) {
    const out: Finding[] = [];
    const items: any[] = Array.isArray(input.items) ? input.items : [];
    if (items.length === 0) return [F("R8.2", "items-missing", "items must be a non-empty list (fail closed)")];
    const floor = Number.isFinite(input.floor) ? Number(input.floor) : DEFAULT_FLOOR;
    const active: string[] = Array.isArray(input.active_surfaces) && input.active_surfaces.length ? input.active_surfaces : DEFAULT_ACTIVE_SURFACES;
    const reraiseMs = (Number.isFinite(input.reraise_hours) ? Number(input.reraise_hours) : DEFAULT_RERAISE_HOURS) * 3600000;

    const at = new Map<string, number>();
    const weeks = new Set<string>();
    for (const it of items) {
      const t = Date.parse(it?.scheduled_at);
      if (Number.isNaN(t)) { out.push(F("R8.2", "time-unparseable", `item ${it?.id ?? "?"}: scheduled_at "${it?.scheduled_at}" is not a time`, it?.id)); continue; }
      at.set(it.id, t);
      weeks.add(weekKey(t));
      if (it.surface === "linkedin" && zoned(t).weekday === "Sun") out.push(F("R8.1", "linkedin-sunday", `item ${it.id} is scheduled on a Sunday (Pacific)`, it.id));
    }
    for (const wk of [...weeks].sort()) {
      const inWeek = items.filter((it) => at.has(it.id) && weekKey(at.get(it.id)!) === wk && LIVE_STATUSES.has(it.status));
      const li = inWeek.filter((it) => it.surface === "linkedin").length;
      if (li < floor) out.push(F("R8.2", "below-weekly-floor", `week of ${wk}: ${li} LinkedIn posts, floor is ${floor}`, wk));
      for (const s of active) if (!inWeek.some((it) => it.surface === s)) out.push(F("R8.3", "surface-missing-in-week", `week of ${wk}: no ${s} item`, `${wk}:${s}`));
    }
    // R8.4 golden hours + foundational first
    for (const it of items) {
      if (!at.has(it.id) || it.priority_class !== "series" || !isGolden(at.get(it.id)!)) continue;
      const wk = weekKey(at.get(it.id)!);
      const displaced = items.find((o) => o.priority_class === "brand_creation" && at.has(o.id) && weekKey(at.get(o.id)!) === wk && !isGolden(at.get(o.id)!));
      if (displaced) out.push(F("R8.4", "series-in-golden-slot", `series item ${it.id} holds a golden slot while brand_creation item ${displaced.id} sits outside golden hours that week`, it.id));
    }
    for (const it of items) {
      if (!it?.depends_on) continue;
      const dep = at.get(it.depends_on);
      if (dep === undefined) out.push(F("R8.4", "dependency-unknown", `item ${it.id} depends on ${it.depends_on}, which is not scheduled (fail closed)`, it.id));
      else if (at.has(it.id) && at.get(it.id)! < dep) out.push(F("R8.4", "dependency-order", `item ${it.id} is scheduled before its dependency ${it.depends_on}`, it.id));
    }
    // R8.5
    for (const d of input.relevance_decisions ?? []) if (["drop", "skip"].includes(String(d?.outcome))) out.push(F("R8.5", "slot-skipped", `item ${d.item_id}: ${d.outcome}; sharpen the post, do not skip the slot`, d.item_id));
    // R8.6
    for (const p of input.pending ?? []) {
      for (const k of ["ask", "deadline", "default_action"]) if (!p?.[k]) out.push(F("R8.6", "pending-field-missing", `pending ${p?.id ?? "?"} lacks ${k}`, p?.id));
      if (["dropped", "cancelled"].includes(p?.status) && /unavailable/i.test(String(p?.reason ?? ""))) out.push(F("R8.6", "dropped-as-unavailable", `pending ${p.id} was ${p.status} because the owner was unavailable; use the default_action instead`, p.id));
      if (["dropped", "cancelled", "resolved", "done"].includes(p?.status)) continue;
      const dl = Date.parse(p?.deadline), lr = Date.parse(p?.last_raised_at);
      if (Number.isNaN(dl)) { if (p?.deadline) out.push(F("R8.6", "time-unparseable", `pending ${p.id}: deadline is not a time`, p.id)); continue; }
      if (ctx.now > dl && (Number.isNaN(lr) || ctx.now - lr > reraiseMs)) out.push(F("R8.6", "pending-not-reraised", `pending ${p.id} is past its deadline and was not re-raised within ${reraiseMs / 3600000}h`, p.id));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
