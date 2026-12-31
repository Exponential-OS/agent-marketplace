import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate } from "../../rules/claim-safety-gate/handler";
import { sha256 } from "../../lib/gate-kit";
import { expectBlock, expectPass } from "./_helpers";

const base = (o: any = {}) => ({ text: "We cut cost 40% in 3 repos.", sources: [{ text: "Cost fell 40% across 3 repos" }], terms: ["secretco"], ...o });
describe("claim-safety-gate", () => {
  test("PASS: grounded numbers, keycap list ignored, terms clean", () => {
    expectPass(evaluate(base({ text: "1️⃣ We cut cost 40% in 3 repos." })));
    expectPass(evaluate(base({ text: 'He said "cost fell".', sources: [], grounded_facts: ['He said "cost fell" today'] })));
  });
  test("R4.8 BLOCK: ungrounded number and ungrounded quote", () => {
    expectBlock(evaluate(base({ text: "We cut cost 90%." })), "R4.8", "number-ungrounded");
    expectBlock(evaluate(base({ text: 'He said "invented line".' })), "R4.8", "quote-ungrounded");
  });
  test("R4.8 BLOCK: fail closed with no sources and a number present", () => { expectBlock(evaluate(base({ sources: [], grounded_facts: [] })), "R4.8", "no-grounding"); });
  test("R4.10 BLOCK: term list missing or empty (fail closed); term present; terms_file", () => {
    expectBlock(evaluate(base({ terms: undefined })), "R4.10", "ip-terms-not-loaded");
    expectBlock(evaluate(base({ terms: [] })), "R4.10", "ip-terms-not-loaded");
    expectBlock(evaluate(base({ text: "SecretCo ships 3 repos 40%." })), "R4.10", "ip-term-present");
    const f = join(mkdtempSync(join(tmpdir(), "ip-")), "t.json"); writeFileSync(f, JSON.stringify(["secretco"]));
    expectPass(evaluate(base({ terms: undefined, terms_file: f })));
    expectBlock(evaluate(base({ terms: undefined, terms_file: "/nonexistent/x.json" })), "R4.10", "ip-terms-not-loaded");
  });
  test("R4.10 BLOCK: customer or roadmap term needs disclosure approval", () => {
    const t = "Acme uses it, 3 repos 40%.";
    const b = base({ text: t, customer_names: ["Acme"], sources: [{ text: "40% 3 repos" }] });
    expectBlock(evaluate(b), "R4.10", "disclosure-unapproved");
    expectPass(evaluate({ ...b, disclosure_approval: { by: "anand", text_sha256: sha256(t) } }));
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
