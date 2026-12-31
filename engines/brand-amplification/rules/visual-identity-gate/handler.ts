#!/usr/bin/env bun
/**
 * visual-identity-gate — playbook R12.1, R12.2, R12.3, R12.6, R12.8.
 * Input: { asset_scope: "personal_brand"|"company_talk", template_id, logo:{path,sha256,rendered_width_px},
 *          colors_used[], fonts_used[], image_text, canonical_logo_sha256 }
 */
import { basename } from "node:path";
import { defineGate, F, type Finding } from "../../lib/gate-kit";

const PALETTE = ["3AA7AB", "68CFD2", "167076", "0C262A", "14363C", "FAFCFC", "606265", "FFFFFF", "000000"];
const FONTS = ["Inter", "Satisfy"];
const LOGO_FILE = "twm-logo.png";
const MAX_LOGO_WIDTH = 200;
// Interpretation: only 6-digit hex is parseable; shorthand or names fail closed.
const normHex = (c: unknown) => String(c ?? "").trim().replace(/^#/, "").toUpperCase();

export const gate = defineGate({
  slug: "visual-identity-gate",
  rules: ["R12.1", "R12.2", "R12.3", "R12.6", "R12.8"],
  remediation: "Use twm-logo.png at the canonical hash and <= 200px, only palette colours, only Inter/Satisfy, show @thewhyman and thewhyman.com (never .blog) in the image, and keep Exponential OS deck templates for company talks only.",
  run(input) {
    const out: Finding[] = [];
    const logo = input.logo;
    if (!logo || typeof logo !== "object") out.push(F("R12.1", "logo-missing", "logo {path, sha256, rendered_width_px} is required (fail closed)"));
    else {
      if (basename(String(logo.path ?? "")) !== LOGO_FILE) out.push(F("R12.1", "logo-file-wrong", `logo must be ${LOGO_FILE}`));
      if (!input.canonical_logo_sha256 || !logo.sha256 || logo.sha256 !== input.canonical_logo_sha256) out.push(F("R12.1", "logo-hash-mismatch", "logo.sha256 must equal canonical_logo_sha256"));
      const w = Number(logo.rendered_width_px);
      if (!(w > 0) || w > MAX_LOGO_WIDTH) out.push(F("R12.1", "logo-too-wide", `rendered_width_px must be 1..${MAX_LOGO_WIDTH} (never upscaled)`));
    }
    if (!Array.isArray(input.colors_used) || !input.colors_used.length) out.push(F("R12.2", "colors-missing", "colors_used[] is required and non-empty (fail closed)"));
    else for (const c of input.colors_used) if (!PALETTE.includes(normHex(c))) out.push(F("R12.2", "colour-off-palette", `${c} is not in the palette`, String(c)));
    if (!Array.isArray(input.fonts_used) || !input.fonts_used.length) out.push(F("R12.3", "fonts-missing", "fonts_used[] is required and non-empty (fail closed)"));
    else for (const f of input.fonts_used) if (!FONTS.includes(String(f))) out.push(F("R12.3", "font-not-allowed", `${f} is not Inter or Satisfy`, String(f)));
    if (typeof input.image_text !== "string" || !input.image_text.trim()) out.push(F("R12.6", "image-text-missing", "image_text is required (fail closed)"));
    else {
      const t = input.image_text.toLowerCase();
      if (!t.includes("@thewhyman")) out.push(F("R12.6", "handle-missing", "image must show @thewhyman"));
      if (!t.includes("thewhyman.com")) out.push(F("R12.6", "domain-missing", "image must show thewhyman.com"));
      if (t.includes(".blog")) out.push(F("R12.6", "blog-in-image", ".blog must not appear in image text"));
    }
    const scope = String(input.asset_scope ?? "");
    if (!["personal_brand", "company_talk"].includes(scope)) out.push(F("R12.8", "asset-scope-unknown", "asset_scope must be personal_brand or company_talk"));
    else if (!String(input.template_id ?? "").trim()) out.push(F("R12.8", "template-id-missing", "template_id is required (fail closed)"));
    else if (scope === "personal_brand" && /deck|exponential-os/i.test(String(input.template_id))) out.push(F("R12.8", "deck-template-on-personal-brand", "Exponential OS deck templates are for company_talk only"));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
