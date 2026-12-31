import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate } from "../../rules/canon-credential-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const home = mkdtempSync(join(tmpdir(), "canon-"));
mkdirSync(join(home, "network", "people"), { recursive: true });
writeFileSync(join(home, "network", "people", "jane-doe.json"), "{}");

describe("canon-credential-gate", () => {
  test("PASS: .com card, clean credential, grounded person", () => {
    expectPass(evaluate({ surface_kind: "card", text: "UC Berkeley Haas EMBA alumnus. thewhyman.com", people: [{ name: "Jane Doe", slug: "jane-doe" }], career_home: home }));
  });
  test("R1.1 BLOCK: .blog on a card footer; .blog link inside post text is fine", () => {
    expectBlock(evaluate({ surface_kind: "image_footer", text: "THEWHYMAN.BLOG" }), "R1.1", "blog-on-brand-surface");
    expectPass(evaluate({ surface_kind: "post", text: "Essay: https://thewhyman.blog/p/x" }));
  });
  test("R1.1 BLOCK: surface_kind missing (fail closed)", () => { expectBlock(evaluate({ text: "hi" }), "R1.1", "surface-kind-missing"); });
  test("R1.2 BLOCK: CTA target is Substack", () => { expectBlock(evaluate({ surface_kind: "cta", cta_url: "https://thewhyman.blog/p/x" }), "R1.2", "cta-not-canonical"); });
  test("R1.5 BLOCK: graduation year, wrong credential wording, LetMeTop spelling", () => {
    expectBlock(evaluate({ surface_kind: "post", text: "UC Berkeley Haas EMBA 2026 alumnus" }), "R1.5", "graduation-year");
    expectBlock(evaluate({ surface_kind: "post", text: "I did a Berkeley EMBA" }), "R1.5", "credential-wording");
    expectBlock(evaluate({ surface_kind: "post", text: "my startup Let Me Top" }), "R1.5", "letmetop-spelling");
  });
  test("R1.6 BLOCK: ungrounded person, missing career_home, separate store", () => {
    expectBlock(evaluate({ surface_kind: "post", people: [{ name: "Nobody", slug: "nobody" }], career_home: home }), "R1.6", "person-ungrounded");
    expectBlock(evaluate({ surface_kind: "post", people: [{ name: "Jane", slug: "jane-doe" }] }), "R1.6", "career-home-missing");
    const h2 = mkdtempSync(join(tmpdir(), "canon2-")); mkdirSync(join(h2, "brand-amplification", "campaigns"), { recursive: true }); writeFileSync(join(h2, "brand-amplification", "campaigns", "tag-targets.md"), "x");
    expectBlock(evaluate({ surface_kind: "post", career_home: h2 }), "R1.6", "separate-handles-store");
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
