import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/surface-format-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const GOOD = "THE HEADLINE\n\nShort line one.\nShort line two.\nShort line three.\n\n1️⃣ First point\n2️⃣ Second point\n3️⃣ Third point\n\nClosing line one.\nClosing line two.\nClosing line three.";
const li = (text: string) => evaluate({ surface: "linkedin", text });

describe("surface-format-gate", () => {
  test("PASS: clean LinkedIn post, X post, Substack row, plan", () => {
    expectPass(li(GOOD));
    expectPass(evaluate({ surface: "x", text: "hello", reply_text: "https://thewhyman.com" }));
    expectPass(evaluate({ surface: "substack", row: "Signal" }));
    expectPass(evaluate({ surface: "x_daily_plan", plan: { actions: [{ type: "reply", at: "2026-12-28T15:00:00Z" }, { type: "post", at: "2026-12-28T16:00:00Z" }] } }));
  });
  test("R3.2 BLOCK: URL in LinkedIn body", () => { expectBlock(li(GOOD + "\nhttps://thewhyman.com/x"), "R3.2", "url-in-post-body"); });
  test("R4.3 BLOCK: Substack without a valid row", () => {
    expectBlock(evaluate({ surface: "substack" }), "R4.3", "row-missing-or-unknown");
    expectBlock(evaluate({ surface: "substack", row: "Misc" }), "R4.3", "row-missing-or-unknown");
  });
  test("R5.1 BLOCK: markdown, plain numbering, long run, blank share, no caps title", () => {
    expectBlock(li(GOOD.replace("Short line one.", "**bold**")), "R5.1", "markdown-present");
    expectBlock(li(GOOD.replace("1️⃣", "1.")), "R5.1", "plain-numbered-list");
    expectBlock(li("TITLE\nl1\nl2\nl3\nl4\nl5"), "R5.1", "no-blank-line-breaks");
    expectBlock(li("TITLE\n\na\n\nb\n\nc"), "R5.1", "too-many-blank-lines");
    expectBlock(li(GOOD.replace("THE HEADLINE", "The headline")), "R5.1", "no-caps-title");
  });
  test("R11.1 BLOCK: X too long for non-premium, and over premium cap", () => {
    expectBlock(evaluate({ surface: "x", text: "a".repeat(281), x_premium: false }), "R11.1", "x-too-long");
    expectBlock(evaluate({ surface: "x", text: "a".repeat(25001) }), "R11.1", "x-too-long");
  });
  test("R11.2 BLOCK: first action is a post, or no reply", () => {
    expectBlock(evaluate({ surface: "x_daily_plan", plan: { actions: [{ type: "post", at: "2026-12-28T15:00:00Z" }, { type: "reply", at: "2026-12-28T16:00:00Z" }] } }), "R11.2", "reply-not-first");
    expectBlock(evaluate({ surface: "x_daily_plan", plan: { actions: [{ type: "post", at: "2026-12-28T15:00:00Z" }] } }), "R11.2", "reply-not-first");
  });
  test("R11.3 BLOCK: URL in X main body", () => { expectBlock(evaluate({ surface: "x", text: "see https://thewhyman.com" }), "R11.3", "url-in-x-body"); });
  test("fail closed: missing surface, missing text, missing plan, bad input", () => {
    expectBlock(evaluate({ text: "x" }), "R5.1", "surface-unknown");
    expectBlock(evaluate({ surface: "linkedin" }), "R3.2", "text-missing");
    expectBlock(evaluate({ surface: "x_daily_plan" }), "R11.2", "plan-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
