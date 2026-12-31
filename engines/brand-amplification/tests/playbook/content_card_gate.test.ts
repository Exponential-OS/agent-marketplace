import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/content-card-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const HDR = ["logo_mark", "photo_header", "signature", "handle", "domain"];
const base = {
  platform: "linkedin", post_text: "THE POST\n\nBody  here.", card_text: "THE POST Body here.", template: "twm-hybrid-card", format: "png",
  pages: [{ width: 1080, height: 1350 }], header_text: "The Why Man @thewhyman thewhyman.com", header_elements: HDR, file_sha256: "abc",
  visual_review: { reviewer: "gemini-vision", file_sha256: "abc", at: "2026-12-28T20:00:00Z" },
  link_carrier: "first_comment", link_url: "https://thewhyman.com/essay",
};
const ev = (o: any) => evaluate({ ...base, ...o });
const article = (n: number) => ({
  source_kind: "long_article", format: "pdf_carousel", card_text: "Summary of the article",
  pages: Array.from({ length: n }, (_, i) => ({ width: 1080, height: 1350, role: i === 0 ? "summary" : "section_summary" })),
});

describe("content-card-gate", () => {
  test("PASS: ONE hybrid card, full text, 1080x1350, reviewed", () => { expectPass(evaluate(base)); });
  test("R5.4 BLOCK: pull-quote card, size, header, visual review", () => {
    expectBlock(ev({ card_text: "THE POST" }), "R5.4", "card-text-mismatch");
    expectBlock(ev({ pages: [{ width: 1080, height: 1080 }] }), "R5.4", "page-size-wrong");
    expectBlock(ev({ header_text: "thewhyman.blog" }), "R5.4", "header-missing-domain");
    expectBlock(ev({ visual_review: undefined }), "R5.4", "visual-review-missing");
    expectBlock(ev({ file_sha256: "different" }), "R5.4", "visual-review-hash-mismatch");
  });
  test("R5.9 BLOCK: no auto-split of an ordinary post; overflow is flagged, not split", () => {
    expectBlock(ev({ pages: [{ width: 1080, height: 1350 }, { width: 1080, height: 1350 }], format: "pdf_carousel" }), "R5.9", "carousel-for-ordinary-post");
    expectBlock(ev({ pages: [{ width: 1080, height: 1350, overflow: true }] }), "R5.9", "overflow-do-not-split");
  });
  test("R5.9: long-article carousel is allowed: summary first, then section cards, 11 pages at most, no extra approval", () => {
    expectPass(ev(article(11)));
    expectPass(ev(article(4)));
    expectBlock(ev(article(12)), "R5.9", "carousel-too-long");
    const noSummary = article(3); noSummary.pages[0].role = "section_summary";
    expectBlock(ev(noSummary), "R5.9", "summary-card-not-first");
    const badRole = article(3); badRole.pages[2].role = "summary";
    expectBlock(ev(badRole), "R5.9", "section-card-role");
    expectBlock(ev({ ...article(3), format: "png" }), "R5.4", "carousel-format");
    expectBlock(ev({ source_kind: "newsletter" }), "R5.9", "source-kind-unknown");
  });
  test("R5.5 BLOCK: wrong template; the old dark B Ink is only an alternate and needs a reason", () => {
    expectBlock(ev({ template: "custom" }), "R5.5", "template-wrong");
    expectBlock(ev({ template: "twm-golden-nugget-B-ink" }), "R5.5", "template-override-unexplained");
    expectPass(ev({ template: "twm-golden-nugget-B-ink", template_override_reason: "standalone quote graphic" }));
    expectBlock(ev({ template: "twm-golden-nugget-A-paper" }), "R5.5", "template-override-unexplained");
  });
  test("R5.6 BLOCK: no carrier, bad link host", () => {
    expectBlock(ev({ link_carrier: undefined }), "R5.6", "link-carrier-missing");
    expectBlock(ev({ link_url: "https://example.com/x" }), "R5.6", "link-url-invalid");
    expectBlock(ev({ link_url: "https://thewhyman.blog/" }), "R5.6", "link-url-invalid");
    expectPass(ev({ link_url: "https://thewhyman.blog/p/some-essay" }));
  });
  test("R12.4 BLOCK: hybrid header elements missing; right template but card content differs from post text", () => {
    expectBlock(ev({ header_elements: ["domain", "handle"] }), "R12.4", "header-element-missing");
    expectBlock(ev({ card_text: "A pull quote" }), "R12.4", "card-content-not-post-text");
  });
  test("R12.5 BLOCK: wrong size for platform (per-platform kit canvases)", () => {
    expectBlock(ev({ platform: "instagram", post_text: "a", card_text: "a", pages: [{ width: 1080, height: 1080 }] }), "R12.5", "size-wrong-for-platform");
    expectBlock(ev({ platform: "x", post_text: "a", card_text: "a", pages: [{ width: 1200, height: 675 }] }), "R12.5", "size-wrong-for-platform");
    expectPass(ev({ platform: "x", post_text: "a", card_text: "a", pages: [{ width: 1080, height: 1350 }] }));
    expectPass(ev({ platform: "x", post_text: "a", card_text: "a", pages: [{ width: 1920, height: 1080 }] }));
    expectPass(ev({ platform: "threads", post_text: "a", card_text: "a", pages: [{ width: 1080, height: 1080 }] }));
    expectPass(ev({ platform: "substack_post", post_text: "a", card_text: "a", pages: [{ width: 1080, height: 1080 }] }));
    expectPass(ev({ platform: "substack_notes", post_text: "a", card_text: "a", pages: [{ width: 1080, height: 1350 }] }));
  });
  test("fail closed: unknown platform, missing text, missing pages, bad input", () => {
    expectBlock(ev({ platform: "tiktok" }), "R12.5", "platform-unknown");
    expectBlock(ev({ post_text: undefined }), "R5.4", "text-missing");
    expectBlock(ev({ pages: undefined }), "R5.4", "pages-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
