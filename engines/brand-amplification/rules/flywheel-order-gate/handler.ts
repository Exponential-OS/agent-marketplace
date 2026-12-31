#!/usr/bin/env bun
/**
 * flywheel-order-gate — playbook R3.1, R4.2.
 *   R3.1 Order: site -> linkedin_article -> linkedin_post -> x and substack_notes -> reddit -> instagram -> facebook.
 *   R4.2 The LinkedIn Article publishes FIRST: a linkedin_post action or timestamp before linkedin_article BLOCKs.
 * Input: { state: {<surface>: {published_at?}}, action: {surface}, required?: string[] }
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

/** Publish order; surfaces sharing a level (x, substack_notes) do not gate each other. */
const LEVEL: Record<string, number> = { site: 0, linkedin_article: 1, linkedin_post: 2, x: 3, substack_notes: 3, reddit: 4, instagram: 5, facebook: 6 };
/** Playbook default required surfaces; later ones only when `required` says so. */
const DEFAULT_REQUIRED = ["site", "linkedin_article", "linkedin_post"];

export const gate = defineGate({
  slug: "flywheel-order-gate",
  rules: ["R3.1", "R4.2"],
  remediation: "Publish in order: site, LinkedIn Article, LinkedIn post, then X and Substack Notes, then Reddit, Instagram, Facebook. Record published_at for each surface as it goes live.",
  run(input) {
    const out: Finding[] = [];
    const state = input.state;
    if (!state || typeof state !== "object") return [F("R3.1", "state-missing", "state is required (fail closed)")];
    const surface = String(input.action?.surface ?? "");
    if (!surface) out.push(F("R3.1", "action-surface-missing", "action.surface is required (fail closed)"));
    else if (!(surface in LEVEL)) out.push(F("R3.1", "unknown-surface", `unknown surface "${surface}"`, surface));
    const required: string[] = Array.isArray(input.required) ? input.required : DEFAULT_REQUIRED;
    for (const r of required) if (!(r in LEVEL)) out.push(F("R3.1", "unknown-surface", `required lists unknown surface "${r}"`, r));
    const ts = (s: string): number | undefined => {
      const v = state[s]?.published_at;
      if (v === undefined || v === null || v === "") return undefined;
      const t = Date.parse(v);
      if (Number.isNaN(t)) { out.push(F("R3.1", "timestamp-unparseable", `${s}.published_at "${v}" is not a time`, s)); return undefined; }
      return t;
    };
    const times: Record<string, number | undefined> = {};
    for (const s of Object.keys(LEVEL)) times[s] = ts(s);

    if (surface in LEVEL) {
      for (const s of required) {
        if (!(s in LEVEL) || LEVEL[s] >= LEVEL[surface] || times[s] !== undefined) continue;
        if (surface === "linkedin_post" && s === "linkedin_article") out.push(F("R4.2", "article-not-first", "the LinkedIn Article must be published before the LinkedIn post", s));
        else out.push(F("R3.1", "earlier-surface-unpublished", `${surface} cannot publish before ${s} has published_at`, s));
      }
    }
    // R4.2: a post timestamp with no earlier article, or earlier than the article.
    if (times.linkedin_post !== undefined && (times.linkedin_article === undefined || times.linkedin_post < times.linkedin_article))
      out.push(F("R4.2", "post-before-article", "linkedin_post timestamp is not after the linkedin_article timestamp", "linkedin_post"));
    // R3.1: non-decreasing timestamps across levels.
    const stamped = Object.keys(LEVEL).filter((s) => times[s] !== undefined);
    for (const a of stamped) for (const b of stamped) {
      if (LEVEL[a] < LEVEL[b] && times[a]! > times[b]!) {
        if (a === "linkedin_article" && b === "linkedin_post") continue; // reported as R4.2
        out.push(F("R3.1", "order-violated", `${b} was published before ${a}`, b));
      }
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
