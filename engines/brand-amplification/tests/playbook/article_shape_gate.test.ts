import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/article-shape-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const text = "I spent 6 years at Google, reaching L6. A $40B market. 20+ repos under a governance layer. The 22-principle Constitutional OS. Co-Dialectic. Haas EMBA.";
const checklist = { category_thinking: true, receipts: true, biographical_shape: true, held_position: true, moat_voice: true, convergence_lede: true, hallucination_naming: false, architectural_framing: false };

describe("article-shape-gate", () => {
  test("PASS: all shape elements, score 6/8", () => { expectPass(evaluate({ text, calibration: { checklist } })); });
  test("R13.1 BLOCK: a missing element is named", () => {
    const r = evaluate({ text: text.replace("$40B", "big"), calibration: { checklist } });
    expectBlock(r, "R13.1", "shape-element-missing");
    expect(r.findings.find((f) => f.code === "shape-element-missing")!.subject).toBe("forty_billion");
    expectBlock(evaluate({ text: text.replace("L6", "senior"), calibration: { checklist } }), "R13.1", "shape-element-missing");
  });
  test("R13.1 BLOCK: empty text and empty markers fail closed; markers overridable", () => {
    expectBlock(evaluate({ text: "", calibration: { checklist } }), "R13.1", "text-missing");
    expectBlock(evaluate({ text, shape_markers: {}, calibration: { checklist } }), "R13.1", "markers-empty");
    expectPass(evaluate({ text: "only this", shape_markers: { x: { all: ["only this"] } }, calibration: { checklist } }));
  });
  test("R13.3 BLOCK: score 5/8, missing calibration, incomplete checklist", () => {
    expectBlock(evaluate({ text, calibration: { checklist: { ...checklist, moat_voice: false } } }), "R13.3", "calibration-low");
    expectBlock(evaluate({ text }), "R13.3", "calibration-missing");
    expectBlock(evaluate({ text, calibration: { checklist: { receipts: true } } }), "R13.3", "checklist-incomplete");
  });
  test("R13.3 BLOCK: weekly sweep needs a Track-3 article", () => {
    expectBlock(evaluate({ text, calibration: { checklist }, sweep: true, weekly_track3_articles: 0 }), "R13.3", "weekly-track3-short");
    expectBlock(evaluate({ text, calibration: { checklist }, sweep: true }), "R13.3", "weekly-track3-short");
    expectPass(evaluate({ text, calibration: { checklist }, sweep: true, weekly_track3_articles: 1 }));
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
