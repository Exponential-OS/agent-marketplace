#!/usr/bin/env bun
/**
 * canon-credential-gate — playbook R1.1, R1.2, R1.5, R1.6.
 *   R1.1 thewhyman.com is the canonical home + CTA target; cards, image footers and CTAs say .com, never .blog.
 *   R1.2 Substack (thewhyman.blog) is a channel, not the canonical home or CTA target.
 *   R1.5 Credential is "UC Berkeley Haas EMBA alumnus", never a graduation year; the startup is spelled "LetMeTop".
 *   R1.6 Named people are grounded in network/people/<slug>.json; no separate handles store may exist.
 *
 * Input: { text?, surface_kind: "post"|"comment"|"reply"|"card"|"image_footer"|"cta"|"note"|"article",
 *          cta_url?, link_urls?[], people?: [{name, slug}], career_home?: "/abs/workspace" }
 * .blog is allowed as a LINK to a published essay in post/comment/reply/note/article text (R7: comments may point
 * at thewhyman.blog essays) but never as a card/footer/CTA target.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineGate, F, hostOf, urlsIn, type Finding } from "../../lib/gate-kit";

const BRAND_ONLY = new Set(["card", "image_footer", "cta"]);
const FORBIDDEN_STORES = ["brand-amplification/campaigns/tag-targets.md", "brand-amplification/identity/mention-handles.json", "brand-amplification/identity/handles-registry.json"];

export const gate = defineGate({
  slug: "canon-credential-gate",
  rules: ["R1.1", "R1.2", "R1.5", "R1.6"],
  remediation: "Use thewhyman.com for every card, footer and CTA (the .blog address is only a Substack channel link inside post text); write the credential as 'UC Berkeley Haas EMBA alumnus' with no year; spell LetMeTop; add each named person to network/people/<slug>.json and delete any separate handles store.",
  run(input) {
    const out: Finding[] = [];
    const kind = String(input.surface_kind ?? "");
    if (!kind) out.push(F("R1.1", "surface-kind-missing", "surface_kind is required so the .com/.blog rule knows whether this is a card/footer/CTA or post text"));
    const text = String(input.text ?? "");
    const links = [...urlsIn(text), ...(input.link_urls ?? []), ...(input.cta_url ? [input.cta_url] : [])];
    if (BRAND_ONLY.has(kind)) {
      if (/thewhyman\.blog/i.test(text) || links.some((u) => hostOf(u).endsWith("thewhyman.blog"))) out.push(F("R1.1", "blog-on-brand-surface", `${kind} references thewhyman.blog; cards, footers and CTAs must say thewhyman.com`));
      if (kind === "cta" && input.cta_url && hostOf(input.cta_url) !== "thewhyman.com") out.push(F("R1.2", "cta-not-canonical", `CTA target ${input.cta_url} is not thewhyman.com; Substack is a channel, not the CTA target`));
    }
    // R1.5 credential and spelling
    if (/\bEMBA\b[^.\n]{0,25}\b(19|20)\d{2}\b|\b(19|20)\d{2}\b[^.\n]{0,12}\bEMBA\b|EMBA\s*'\d{2}|class of (19|20)\d{2}/i.test(text)) out.push(F("R1.5", "graduation-year", "never write a graduation year next to the EMBA credential"));
    for (const m of text.matchAll(/\b[^.\n]{0,30}\bEMBA\b/gi)) if (/berkeley/i.test(m[0]) && !/haas/i.test(text)) { out.push(F("R1.5", "credential-wording", "credential must read 'UC Berkeley Haas EMBA alumnus'")); break; }
    if (/let\s*me\s*top|letmetop/i.test(text)) for (const m of text.matchAll(/let\s*me\s*top|letmetop/gi)) if (m[0] !== "LetMeTop") { out.push(F("R1.5", "letmetop-spelling", `"${m[0]}" must be spelled LetMeTop`)); break; }
    // R1.6 grounding + no separate store
    const home = input.career_home ? String(input.career_home) : "";
    if ((input.people?.length ?? 0) > 0 && !home) out.push(F("R1.6", "career-home-missing", "named people were supplied but career_home is not set, so grounding cannot be checked (fail closed)"));
    for (const p of input.people ?? []) {
      if (!p?.slug) { out.push(F("R1.6", "person-ungrounded", `${p?.name ?? "?"}: no slug, so no network/people file`, p?.name)); continue; }
      if (home && !existsSync(join(home, "network", "people", `${p.slug}.json`)) && !existsSync(join(home, "network", "companies", `${p.slug}.json`))) out.push(F("R1.6", "person-ungrounded", `network/people/${p.slug}.json (or network/companies/${p.slug}.json) does not exist`, p.name));
    }
    if (home) for (const s of FORBIDDEN_STORES) if (existsSync(join(home, s))) out.push(F("R1.6", "separate-handles-store", `${s} exists; people and company handles live only in network/people and network/companies`));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
