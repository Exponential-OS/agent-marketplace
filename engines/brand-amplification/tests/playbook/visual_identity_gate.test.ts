import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/visual-identity-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const base = {
  asset_scope: "personal_brand", template_id: "twm-golden-nugget-B-ink",
  logo: { path: "/assets/twm-logo.png", sha256: "h1", rendered_width_px: 180 }, canonical_logo_sha256: "h1",
  colors_used: ["#3aa7ab", "167076", "FFFFFF", "#000000"], fonts_used: ["Inter", "Satisfy"], image_text: "@thewhyman  thewhyman.com",
};
const ev = (o: any) => evaluate({ ...base, ...o });

describe("visual-identity-gate", () => {
  test("PASS: canonical logo, palette, fonts, footer, personal template", () => { expectPass(evaluate(base)); });
  test("R12.1 BLOCK: wrong file, wrong hash, too wide, missing logo", () => {
    expectBlock(ev({ logo: { ...base.logo, path: "/a/logo.png" } }), "R12.1", "logo-file-wrong");
    expectBlock(ev({ logo: { ...base.logo, sha256: "other" } }), "R12.1", "logo-hash-mismatch");
    expectBlock(ev({ logo: { ...base.logo, rendered_width_px: 201 } }), "R12.1", "logo-too-wide");
    expectBlock(ev({ logo: undefined }), "R12.1", "logo-missing");
  });
  test("R12.2 BLOCK: off-palette colour", () => { expectBlock(ev({ colors_used: ["#FF0000"] }), "R12.2", "colour-off-palette"); });
  test("R12.3 BLOCK: font outside Inter/Satisfy", () => { expectBlock(ev({ fonts_used: ["Inter", "Arial"] }), "R12.3", "font-not-allowed"); });
  test("R12.6 BLOCK: missing handle, missing domain, .blog in image", () => {
    expectBlock(ev({ image_text: "thewhyman.com" }), "R12.6", "handle-missing");
    expectBlock(ev({ image_text: "@thewhyman" }), "R12.6", "domain-missing");
    expectBlock(ev({ image_text: "@thewhyman thewhyman.com thewhyman.blog" }), "R12.6", "blog-in-image");
  });
  test("R12.8 BLOCK: deck template on personal brand; allowed for company talk", () => {
    expectBlock(ev({ template_id: "exponential-os-deck-1" }), "R12.8", "deck-template-on-personal-brand");
    expectPass(ev({ asset_scope: "company_talk", template_id: "exponential-os-deck-1" }));
  });
  test("fail closed: empty colours/fonts, unknown scope, bad input", () => {
    expectBlock(ev({ colors_used: [] }), "R12.2", "colors-missing");
    expectBlock(ev({ fonts_used: undefined }), "R12.3", "fonts-missing");
    expectBlock(ev({ asset_scope: "x" }), "R12.8", "asset-scope-unknown");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
