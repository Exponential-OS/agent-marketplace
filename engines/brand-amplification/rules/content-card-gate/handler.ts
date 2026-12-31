#!/usr/bin/env bun
/**
 * content-card-gate — playbook R5.4, R5.5, R5.6, R5.9, R12.4, R12.5.
 * Default = ONE single hybrid card with the full post text (R5.4, R12.4). A multi-page carousel is allowed ONLY for a long
 * article turned into a post: summary card first, then section-summary cards, 11 pages at most (R5.9). A too-tall ordinary
 * post is never auto-split: it is flagged (see card-typography-gate R12.12).
 * Input: { platform, source_kind: "post"|"long_article" (default post), post_text, card_text, template, template_override_reason?,
 *          format, pages:[{width,height,overflow?,role?:"summary"|"section_summary"}], header_text,
 *          header_elements:["logo_mark","photo_header","signature","handle","domain"], file_sha256,
 *          visual_review:{reviewer,file_sha256,at}, link_carrier, link_url }
 */
import { defineGate, F, hostOf, normText, type Finding } from "../../lib/gate-kit";

const CANON_TEMPLATE = "twm-hybrid-card";
const ALT_TEMPLATES = ["B-ink", "A-paper", "C-teal-field"].map((s) => `twm-golden-nugget-${s}`); // interpretation: spec lists the alternates by suffix
const HEADER_ELEMENTS = ["logo_mark", "photo_header", "signature", "handle", "domain"];
const MAX_CAROUSEL_PAGES = 11; // interpretation: "about 11 pages total" (summary + about 10 sections) is enforced as a hard cap of 11
const CARRIERS = ["first_comment", "article_card", "bio_link"];
type Size = [number, number];
const SIZES: Record<string, Size[]> = {
  linkedin: [[1080, 1350]], instagram: [[1080, 1350]], threads: [[1080, 1350], [1080, 1080]], x: [[1080, 1350], [1920, 1080]],
  substack_notes: [[1080, 1350], [1080, 1080]], substack_post: [[1080, 1080]],
};
// Interpretation: "thewhyman.blog essay URL" = a /p/<slug> Substack post path; the .blog home page alone is not an essay.
const isEssayUrl = (u: string) => { try { return hostOf(u) === "thewhyman.blog" && /^\/p\/[^/]+/.test(new URL(u).pathname); } catch { return false; } };

const isCarousel = (input: any) => String(input.source_kind ?? "post") === "long_article" && Array.isArray(input.pages) && input.pages.length > 1;

export const gate = defineGate({
  slug: "content-card-gate",
  rules: ["R5.4", "R5.5", "R5.6", "R5.9", "R12.4", "R12.5"],
  remediation: "Render ONE hybrid card (twm-hybrid-card) with the full post text word for word at the platform's size, header with logo mark, photo, signature, @thewhyman and thewhyman.com, get a vision review of the exact rendered file, and name the link carrier and a thewhyman.com or thewhyman.blog essay link. Use a carousel only for a long article (summary card first, at most 11 pages). Never split a too-tall post: flag it for Anand.",
  run(input) {
    const out: Finding[] = [];
    const platform = String(input.platform ?? "");
    const sizes = SIZES[platform];
    if (!sizes) out.push(F("R12.5", "platform-unknown", `platform "${platform}" is missing or not one of ${Object.keys(SIZES).join(", ")}`));
    if (typeof input.post_text !== "string" || !input.post_text.trim() || typeof input.card_text !== "string" || !input.card_text.trim()) out.push(F("R5.4", "text-missing", "post_text and card_text are required (fail closed)"));
    else if (isCarousel(input)) { /* long-article carousel: cards summarize sections, so verbatim text is not required (R5.9) */ }
    else if (normText(input.card_text) !== normText(input.post_text)) {
      out.push(F("R5.4", "card-text-mismatch", "card must carry the FULL post text word for word; a pull-quote-only card is not allowed"));
      if (input.template === CANON_TEMPLATE) out.push(F("R12.4", "card-content-not-post-text", "template is right but the card content differs from the post text; the template is style only"));
    }
    const pages: any[] = Array.isArray(input.pages) ? input.pages : [];
    if (!pages.length) out.push(F("R5.4", "pages-missing", "pages[] with width/height is required (fail closed)"));
    for (const [i, p] of pages.entries()) {
      const w = Number(p?.width), h = Number(p?.height);
      if (!(w > 0 && h > 0)) { out.push(F("R5.4", "page-size-missing", `page ${i + 1} has no width/height`)); continue; }
      if (platform === "linkedin" && !(w === 1080 && h === 1350)) out.push(F("R5.4", "page-size-wrong", `page ${i + 1} is ${w}x${h}; LinkedIn cards are 1080x1350`));
      if (sizes && !sizes.some(([sw, sh]) => sw === w && sh === h)) out.push(F("R12.5", "size-wrong-for-platform", `page ${i + 1} is ${w}x${h}; ${platform} allows ${sizes.map((s) => s.join("x")).join(" or ")}`));
    }
    const kind = String(input.source_kind ?? "post");
    if (!["post", "long_article"].includes(kind)) out.push(F("R5.9", "source-kind-unknown", 'source_kind must be "post" or "long_article"'));
    if (pages.length > 1) {
      if (kind !== "long_article") out.push(F("R5.9", "carousel-for-ordinary-post", "a carousel is only for a long article turned into a post; an ordinary post stays ONE image (too tall? flag it for Anand, never split)"));
      else {
        if (input.format !== "pdf_carousel") out.push(F("R5.4", "carousel-format", "more than one page requires format pdf_carousel"));
        if (pages.length > MAX_CAROUSEL_PAGES) out.push(F("R5.9", "carousel-too-long", `${pages.length} pages; the approved format is a summary card plus about 10 section cards (${MAX_CAROUSEL_PAGES} at most)`));
        if (pages[0]?.role !== "summary") out.push(F("R5.9", "summary-card-not-first", 'page 1 must be the summary card (role "summary")'));
        pages.slice(1).forEach((p, i) => { if (p?.role !== "section_summary") out.push(F("R5.9", "section-card-role", `page ${i + 2} must be a section summary card (role "section_summary")`)); });
      }
    }
    if (pages.length === 1 && pages[0]?.overflow === true) out.push(F("R5.9", "overflow-do-not-split", "the single card overflows: do not split it into a carousel and do not shrink the type; flag it for Anand (R12.12)"));
    if (!/thewhyman\.com/i.test(String(input.header_text ?? ""))) out.push(F("R5.4", "header-missing-domain", "card header must show thewhyman.com"));
    const els: string[] = Array.isArray(input.header_elements) ? input.header_elements : [];
    for (const e of HEADER_ELEMENTS) if (!els.includes(e)) out.push(F("R12.4", "header-element-missing", `hybrid card header must include ${e}`, e));
    const vr = input.visual_review;
    if (!vr || !vr.reviewer || !vr.file_sha256 || Number.isNaN(Date.parse(String(vr.at ?? "")))) out.push(F("R5.4", "visual-review-missing", "visual_review {reviewer, file_sha256, at} is required"));
    else if (!input.file_sha256 || vr.file_sha256 !== input.file_sha256) out.push(F("R5.4", "visual-review-hash-mismatch", "visual_review.file_sha256 must equal the exact rendered file's sha256"));
    // R5.5
    const t = String(input.template ?? "");
    if (t !== CANON_TEMPLATE) {
      if (!ALT_TEMPLATES.includes(t)) out.push(F("R5.5", "template-wrong", `template must be ${CANON_TEMPLATE}`));
      else if (!String(input.template_override_reason ?? "").trim()) out.push(F("R5.5", "template-override-unexplained", `alternate template ${t} needs template_override_reason`));
    }
    // R5.6
    if (!CARRIERS.includes(String(input.link_carrier ?? ""))) out.push(F("R5.6", "link-carrier-missing", `link_carrier must be one of ${CARRIERS.join(", ")}`));
    const url = String(input.link_url ?? "");
    if (!url || !(hostOf(url) === "thewhyman.com" || isEssayUrl(url))) out.push(F("R5.6", "link-url-invalid", "link_url must be on thewhyman.com or a thewhyman.blog essay URL (/p/...)"));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
