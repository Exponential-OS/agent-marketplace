#!/usr/bin/env bun
/**
 * article-shape-gate — playbook R13.1, R13.3.
 *   R13.1 Article text carries each required shape element (regex markers, overridable via shape_markers).
 *   R13.3 Calibration checklist of 8 booleans scores >= 6; weekly sweep needs >= 1 Track-3 article.
 *
 * Input: { text, shape_markers?: {name: {all?: string[], any?: string[]}}, calibration?: {checklist}, sweep?, weekly_track3_articles? }
 * Playbook register item E flags some default markers as stale; they are config and the gate applies what the playbook says.
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

type Marker = { all?: string[]; any?: string[] };
/** Defaults taken verbatim from the playbook R13.1 element list (case-insensitive regex sources). */
export const DEFAULT_SHAPE_MARKERS: Record<string, Marker> = {
  google_tenure: { all: ["6 years at Google", "\\bL6\\b"] },
  forty_billion: { all: ["\\$40B"] },
  repos_or_governance: { any: ["20\\+ repos", "governance layer"] },
  principles_or_os: { any: ["22-principle", "Constitutional OS"] },
  co_dialectic: { all: ["Co-Dialectic"] },
  haas_emba: { all: ["Haas EMBA"] },
};
export const CHECKLIST_KEYS = ["category_thinking", "receipts", "biographical_shape", "held_position", "moat_voice", "convergence_lede", "hallucination_naming", "architectural_framing"];
/** Playbook threshold: 6 of 8. */
export const MIN_SCORE = 6;
export const MIN_WEEKLY_TRACK3 = 1;

export const gate = defineGate({
  slug: "article-shape-gate",
  rules: ["R13.1", "R13.3"],
  remediation: "Add each missing shape element named in the findings; raise the calibration checklist to at least 6 of 8; publish at least one Track-3 article in the week.",
  run(input) {
    const out: Finding[] = [];
    const text = typeof input.text === "string" ? input.text : "";
    if (!text.trim()) out.push(F("R13.1", "text-missing", "article text is required (fail closed)"));
    else {
      const markers: Record<string, Marker> = input.shape_markers ?? DEFAULT_SHAPE_MARKERS;
      const names = Object.keys(markers);
      if (names.length === 0) out.push(F("R13.1", "markers-empty", "shape_markers is empty (fail closed)"));
      for (const n of names) {
        const m = markers[n] ?? {};
        const all = m.all ?? [], any = m.any ?? [];
        if (!all.length && !any.length) { out.push(F("R13.1", "marker-empty", `marker ${n} has no patterns (fail closed)`, n)); continue; }
        const ok = all.every((p) => new RegExp(p, "i").test(text)) && (!any.length || any.some((p) => new RegExp(p, "i").test(text)));
        if (!ok) out.push(F("R13.1", "shape-element-missing", `article is missing shape element: ${n}`, n));
      }
    }
    const cl = input.calibration?.checklist;
    if (!cl || typeof cl !== "object") out.push(F("R13.3", "calibration-missing", "calibration.checklist is required (fail closed)"));
    else {
      const bad = CHECKLIST_KEYS.filter((k) => typeof cl[k] !== "boolean");
      if (bad.length) out.push(F("R13.3", "checklist-incomplete", `checklist items missing or not boolean: ${bad.join(", ")}`));
      else {
        const score = CHECKLIST_KEYS.filter((k) => cl[k]).length;
        if (score < MIN_SCORE) out.push(F("R13.3", "calibration-low", `calibration score ${score}/8 is below ${MIN_SCORE}`));
      }
    }
    if (input.sweep === true && !(typeof input.weekly_track3_articles === "number" && input.weekly_track3_articles >= MIN_WEEKLY_TRACK3)) out.push(F("R13.3", "weekly-track3-short", `weekly sweep needs weekly_track3_articles >= ${MIN_WEEKLY_TRACK3}`));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
