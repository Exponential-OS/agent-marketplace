// card-typography-gate: R12.9 (fixed spec), R12.10 (shared typography), R12.11 (PROVISIONAL, pending only),
// R12.12 (never cut/reword/shrink/split), R12.13 (scheduled images untouched), R12.14 (alt text).
import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/card-typography-gate/handler";
import { PLATFORM_SPECS, SHARED } from "../../lib/card-spec";
import { expectBlock, expectPass } from "./_helpers";

const L = PLATFORM_SPECS.linkedin;
const spec = () => ({ ...SHARED, body_px: L.body_px, line_height_px: L.line_height_px, title_px: L.title_px, title_line_height_px: L.title_line_height_px, paragraph_extra_px: L.paragraph_extra_px, margin_left: L.margin_left, margin_right: L.margin_right, text_top_px: L.text_top_px, text_bottom_px: L.text_bottom_px });
const base = { platform: "linkedin", action: "render_card", spec: spec(), canvas: [1080, 1350], words: 100, text_line_area_pct: 55, fits: true, text_modified: { shrunk: false, cut: false, reworded: false, split: false }, alt_text: "Card with the full post text on the hybrid template." };
const ev = (o: any) => evaluate({ ...base, ...o });
const withSpec = (o: any) => ev({ spec: { ...spec(), ...o } });

describe("card-typography-gate", () => {
  test("PASS: fixed spec, fits, within the proposed limits; the provisional note is pending, not a block", () => {
    const r = evaluate(base);
    expectPass(r);
    expect(r.pending.map((f) => f.code)).toEqual(["provisional-values-in-force"]);
    expect(r.pending[0].detail).toContain("PROVISIONAL");
  });
  test("R12.9 BLOCK: any per-post resize of the fixed spec, wrong canvas, missing spec, unknown platform", () => {
    expectBlock(withSpec({ body_px: 34 }), "R12.9", "type-resized-per-post");
    expectBlock(withSpec({ line_height_px: 50 }), "R12.9", "type-resized-per-post");
    expectBlock(withSpec({ title_px: 44 }), "R12.9", "type-resized-per-post");
    expectBlock(withSpec({ margin_left: 40 }), "R12.9", "type-resized-per-post");
    expectBlock(ev({ canvas: [1080, 1080] }), "R12.9", "canvas-not-fixed");
    expectBlock(ev({ spec: undefined }), "R12.9", "spec-missing");
    expectBlock(ev({ platform: "tiktok" }), "R12.9", "platform-unknown");
  });
  test("R12.9: each platform has its own fixed spec (substack post image is a square, X landscape is separate)", () => {
    const sp = PLATFORM_SPECS.substack_post;
    expectPass(ev({ platform: "substack_post", canvas: [1080, 1080], spec: { ...SHARED, ...sp }, words: 80, text_line_area_pct: 50 }));
    expectBlock(ev({ platform: "substack_post", canvas: [1080, 1080], spec: spec() }), "R12.9", "type-resized-per-post"); // portrait bottom limit on a square card
  });
  test("R12.10 BLOCK: font, weights, spacing, alignment, colours, top alignment", () => {
    expectBlock(withSpec({ font_family: "Georgia" }), "R12.10", "font-not-inter");
    expectBlock(withSpec({ body_weight: 500 }), "R12.10", "body-weight-wrong");
    expectBlock(withSpec({ title_weight: 600 }), "R12.10", "title-weight-wrong");
    expectBlock(withSpec({ letter_spacing_em: -0.02 }), "R12.10", "letter-spacing-wrong");
    expectBlock(withSpec({ align: "justify" }), "R12.10", "not-left-aligned");
    expectBlock(withSpec({ body_color: "#000000" }), "R12.10", "colour-wrong");
    expectBlock(withSpec({ panel_color: "#FFFFFF" }), "R12.10", "colour-wrong");
    expectBlock(withSpec({ top_align: false }), "R12.10", "not-top-aligned");
  });
  test("R12.11 PROVISIONAL: over the proposed limits => pending warnings only, verdict stays PASS, nothing is changed", () => {
    const r = ev({ words: 158, text_line_area_pct: 82 });
    expect(r.verdict).toBe("PASS");
    expect(r.findings).toEqual([]);
    expect(r.pending.map((f) => f.code).sort()).toEqual(["fill-over-proposed-limit", "provisional-values-in-force", "words-over-proposed-limit"]);
    expect(r.pending.every((f) => f.provisional && f.rule_id === "R12.11")).toBe(true);
    expect(r.reason).toContain("PROVISIONAL");
  });
  test("R12.12 BLOCK: automatic shrink/cut/reword/split, and a card that does not fit is flagged, never rendered", () => {
    for (const k of ["shrunk", "cut", "reworded", "split"]) expectBlock(ev({ text_modified: { ...base.text_modified, [k]: true } }), "R12.12", "text-auto-modified");
    expectBlock(ev({ text_modified: undefined }), "R12.12", "text-modification-unreported");
    expectBlock(ev({ fits: false }), "R12.12", "does-not-fit-flag-for-owner");
    expectBlock(ev({ fits: undefined }), "R12.12", "fit-unknown");
    expectBlock(ev({ action: "bogus" }), "R12.12", "action-unknown");
    // the correct path for 153-199 word posts: flag for Anand with numbers; PASS, with the provisional warning
    const flag = ev({ action: "flag_for_owner", words: 158, fits: false });
    expect(flag.verdict).toBe("PASS");
    expectBlock(ev({ action: "flag_for_owner", words: undefined }), "R12.12", "flag-without-numbers");
  });
  test("R12.13 BLOCK: scheduled post images stay untouched without Anand's approval", () => {
    expectBlock(ev({ action: "replace_scheduled_image" }), "R12.13", "scheduled-image-untouchable");
    expectBlock(ev({ scheduled_post: true }), "R12.13", "scheduled-image-untouchable");
    expectPass(ev({ action: "replace_scheduled_image", owner_approved_change: true }));
  });
  test("R12.14 BLOCK: no alt text and the text is not in the post", () => {
    expectBlock(ev({ alt_text: "" }), "R12.14", "no-alt-text");
    expectPass(ev({ alt_text: "", full_text_in_post: true }));
  });
  test("fail closed on bad input", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
