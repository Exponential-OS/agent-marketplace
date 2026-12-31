#!/usr/bin/env bun
/**
 * card-typography-gate: playbook R12.9, R12.10, R12.11, R12.12, R12.13, R12.14.
 * FINAL rules BLOCK. R12.11 (proposed density limits and body size) is PROVISIONAL: it only ever adds `pending` warnings.
 * Input: { platform, action: "render_card"|"flag_for_owner"|"replace_scheduled_image", spec:{...fields of lib/card-spec.ts},
 *          words, text_line_area_pct, fits, text_modified:{shrunk,cut,reworded,split}, scheduled_post?, owner_approved_change?,
 *          alt_text?, full_text_in_post? }
 * Never rewrites, shrinks or cuts anything: it only reports.
 */
import { PLATFORM_SPECS, PROVISIONAL_FIELDS, SHARED } from "../../lib/card-spec";
import { defineGate, F, P, type Finding } from "../../lib/gate-kit";

const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();

export const gate = defineGate({
  slug: "card-typography-gate",
  rules: ["R12.9", "R12.10", "R12.11", "R12.12", "R12.13", "R12.14"],
  remediation: "Render with the platform's fixed brand type spec (playbook Appendix A) and never resize per post. If the verbatim text does not fit, do NOT shrink, cut, reword or split it: use action flag_for_owner with the word count and overflow, and wait for Anand. Never touch the image of a scheduled post without his approval.",
  run(input) {
    const out: Finding[] = [];
    const action = String(input.action ?? "");
    const spec = PLATFORM_SPECS[String(input.platform ?? "")];
    if (!["render_card", "flag_for_owner", "replace_scheduled_image"].includes(action)) out.push(F("R12.12", "action-unknown", "action must be render_card, flag_for_owner or replace_scheduled_image"));
    if (!spec) { out.push(F("R12.9", "platform-unknown", `platform must be one of ${Object.keys(PLATFORM_SPECS).join(", ")}`)); return out; }
    // R12.13: scheduled posts keep their images.
    if (action === "replace_scheduled_image" || (input.scheduled_post === true && action === "render_card")) {
      if (input.owner_approved_change !== true) out.push(F("R12.13", "scheduled-image-untouchable", "a scheduled post keeps its current image until Anand decides; no owner approval was supplied"));
    }
    if (action === "flag_for_owner") {
      const w = Number(input.words);
      if (!(w > 0)) out.push(F("R12.12", "flag-without-numbers", "a flag for Anand must carry the word count (and overflow) so he can decide in one look"));
      return out.concat(pendingNote(input));
    }
    // R12.12: never modify the text automatically; no render when it does not fit.
    const tm = input.text_modified;
    if (!tm || typeof tm !== "object") out.push(F("R12.12", "text-modification-unreported", "text_modified {shrunk,cut,reworded,split} is required (fail closed)"));
    else for (const k of ["shrunk", "cut", "reworded", "split"]) if (tm[k] === true) out.push(F("R12.12", "text-auto-modified", `text was automatically ${k}; never cut, reword, shrink or split without Anand's approval`, k));
    if (input.fits === false) out.push(F("R12.12", "does-not-fit-flag-for-owner", "the verbatim text does not fit the fixed spec: do not render a shrunk or split card; flag it for Anand (action flag_for_owner)"));
    else if (input.fits !== true) out.push(F("R12.12", "fit-unknown", "fits must be true or false (fail closed)"));
    // R12.9 / R12.10: the spec must be the fixed one.
    const s = input.spec;
    if (!s || typeof s !== "object") out.push(F("R12.9", "spec-missing", "spec {font_family, body_px, ...} is required (fail closed)"));
    else {
      for (const k of ["body_px", "line_height_px", "title_px", "title_line_height_px", "paragraph_extra_px", "margin_left", "margin_right", "text_top_px", "text_bottom_px"] as const)
        if (Number(s[k]) !== spec[k]) out.push(F("R12.9", "type-resized-per-post", `${k} is ${s[k]} but the fixed ${input.platform} spec is ${spec[k]}; never resize per post`, k));
      const canvas = Array.isArray(input.canvas) ? input.canvas : null;
      if (canvas && (canvas[0] !== spec.canvas[0] || canvas[1] !== spec.canvas[1])) out.push(F("R12.9", "canvas-not-fixed", `canvas ${canvas.join("x")} is not the fixed ${spec.canvas.join("x")}`));
      if (lc(s.font_family) !== lc(SHARED.font_family)) out.push(F("R12.10", "font-not-inter", `font_family must be ${SHARED.font_family}`));
      if (Number(s.body_weight) !== SHARED.body_weight) out.push(F("R12.10", "body-weight-wrong", `body weight must be ${SHARED.body_weight}`));
      if (Number(s.title_weight) !== SHARED.title_weight) out.push(F("R12.10", "title-weight-wrong", `opening paragraph weight must be ${SHARED.title_weight}`));
      if (Number(s.letter_spacing_em) !== SHARED.letter_spacing_em) out.push(F("R12.10", "letter-spacing-wrong", "letter spacing must be 0 em"));
      if (lc(s.align) !== SHARED.align) out.push(F("R12.10", "not-left-aligned", `alignment must be left (never justified), got "${s.align}"`));
      for (const k of ["body_color", "title_color", "panel_color", "frame_color"] as const) if (lc(s[k]) !== lc(SHARED[k])) out.push(F("R12.10", "colour-wrong", `${k} must be ${SHARED[k]}`, k));
      if (s.top_align !== true) out.push(F("R12.10", "not-top-aligned", "content must be top-aligned with leftover space at the bottom"));
    }
    // R12.14
    const alt = String(input.alt_text ?? "").trim();
    if (alt.length < 20 && input.full_text_in_post !== true) out.push(F("R12.14", "no-alt-text", "provide descriptive alt_text (20+ characters) or put the full text in the post (full_text_in_post true)"));
    // R12.11 PROVISIONAL: pending only, never BLOCK.
    const words = Number(input.words), area = Number(input.text_line_area_pct);
    if (words > spec.max_words) out.push(P("R12.11", "words-over-proposed-limit", `${words} words exceeds the proposed ${spec.max_words}; flag it, do not cut`));
    if (area > spec.max_text_line_area_pct) out.push(P("R12.11", "fill-over-proposed-limit", `${area}% text-line area exceeds the proposed ${spec.max_text_line_area_pct}%`));
    return out.concat(pendingNote(input));
  },
});
function pendingNote(input: any): Finding[] {
  const spec = PLATFORM_SPECS[String(input.platform ?? "")];
  return spec ? [P("R12.11", "provisional-values-in-force", `body size ${spec.body_px}px and the density limits (${PROVISIONAL_FIELDS.join(", ")}) are the Bot's proposal, not Anand's decision`)] : [];
}
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
