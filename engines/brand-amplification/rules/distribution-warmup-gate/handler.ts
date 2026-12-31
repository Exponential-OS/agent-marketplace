#!/usr/bin/env bun
/**
 * distribution-warmup-gate — playbook R9.1 .. R9.4 (WhatsApp warm-up).
 * Input: { post:{value_tier}, text?, send_plan:{groups:[id], sends:[{group_id, text, approval:{text_sha256, by}}]},
 *          all_groups:[{id, fits}], history:[{group_id, at}], max_per_week?, pitch_form:{reason}, now }
 * Interpretation: each id listed in send_plan.groups is one planned send; its send record is the entry in
 * send_plan.sends with the same group_id.
 */
import { defineGate, F, sha256, type Finding } from "../../lib/gate-kit";

const DEFAULT_MAX_PER_WEEK = 2; // INTERPRETATION of the playbook's "about twice a week".
const WEEK_MS = 7 * 86400000;
const EXPLAIN_WINDOW = 160; // R9.3 characters after the mention.
const MIN_APPOSITIVE_WORDS = 5; // R9.3
const COMMUNITY = /LinkedIn AI & Tech Community/g;
const PITCH_REASONS = new Set(["timely_news", "community_prompt"]);

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
function explained(after: string): boolean {
  const w = after.slice(0, EXPLAIN_WINDOW);
  if (/\b(is|are) a\b/i.test(w)) return true;
  const paren = w.match(/\(([^)]*)\)/);
  if (paren && words(paren[1]) >= MIN_APPOSITIVE_WORDS) return true;
  const app = w.match(/^\s*,([^,]*),/);
  return !!app && words(app[1]) >= MIN_APPOSITIVE_WORDS;
}

export const gate = defineGate({
  slug: "distribution-warmup-gate",
  rules: ["R9.1", "R9.2", "R9.3", "R9.4"],
  remediation: "Warm up WhatsApp only for high-value posts, send to every fitting group within the weekly cap with Anand's approval of the exact text, explain the LinkedIn AI & Tech Community, and use a timely_news or community_prompt reason.",
  run(input, ctx) {
    const out: Finding[] = [];
    if (input.post?.value_tier !== "high") out.push(F("R9.1", "not-high-value", `post.value_tier is "${input.post?.value_tier ?? "missing"}"; WhatsApp warm-up is for high-value posts only`));
    // R9.2
    const plan = input.send_plan, all = input.all_groups;
    if (!plan || !Array.isArray(plan.groups) || plan.groups.length === 0 || !Array.isArray(all) || all.length === 0 || !Array.isArray(input.history)) {
      out.push(F("R9.2", "plan-missing", "send_plan.groups, all_groups and history are required (fail closed)"));
    } else {
      const max = Number.isFinite(input.max_per_week) ? Number(input.max_per_week) : DEFAULT_MAX_PER_WEEK;
      const planned: string[] = plan.groups.map((g: any) => String(g?.id ?? g));
      for (const g of all) if (g?.fits === true && !planned.includes(String(g.id))) out.push(F("R9.2", "fitting-group-omitted", `group ${g.id} fits but is not in the send plan`, String(g.id)));
      for (const id of new Set(planned)) {
        const recent = input.history.filter((h: any) => String(h?.group_id) === id && ctx.now - Date.parse(h?.at) <= WEEK_MS && ctx.now >= Date.parse(h?.at)).length;
        const count = recent + planned.filter((p) => p === id).length;
        if (count > max) out.push(F("R9.2", "weekly-cap-exceeded", `group ${id}: ${recent} sent in the last 7 days plus planned exceeds ${max}`, id));
      }
      const sends: any[] = Array.isArray(plan.sends) ? plan.sends : [];
      for (const id of new Set(planned)) {
        const s = sends.find((x) => String(x?.group_id) === id);
        if (!s || !s.text || s.approval?.by !== "anand" || !s.approval?.text_sha256 || s.approval.text_sha256 !== sha256(String(s.text)))
          out.push(F("R9.2", "send-unapproved", `group ${id}: no send with Anand's approval of the exact text (sha256 must match)`, id));
      }
    }
    // R9.3
    const texts: string[] = [input.text, ...(input.send_plan?.sends ?? []).map((s: any) => s?.text)].filter((t) => typeof t === "string" && t);
    if (texts.length === 0) out.push(F("R9.3", "text-missing", "no message text supplied to check (fail closed)"));
    for (const t of texts) for (const m of t.matchAll(COMMUNITY)) if (!explained(t.slice(m.index! + m[0].length))) { out.push(F("R9.3", "community-unexplained", "LinkedIn AI & Tech Community is mentioned without an explanatory clause within 160 characters")); break; }
    // R9.4
    const reason = input.pitch_form?.reason;
    if (!PITCH_REASONS.has(reason)) out.push(F("R9.4", "pitch-reason", `pitch_form.reason "${reason ?? "missing"}" must be timely_news or community_prompt`));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
