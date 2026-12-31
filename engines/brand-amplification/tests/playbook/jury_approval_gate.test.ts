import { describe, expect, test } from "bun:test";
import { evaluate, factSignature } from "../../rules/jury-approval-gate/handler";
import { sha256 } from "../../lib/gate-kit";
import { expectBlock, expectPass } from "./_helpers";

const text = "Ship the harness first. 3 repos.";
const jury = (o: any = {}) => ({ text_sha256: sha256(text), at: "2026-12-28T10:00:00Z", stage1: [{ family: "openai", verdict: "PASS", router_tier: "free" }, { family: "google", verdict: "PASS", router_tier: "free" }], ...o });
const staging = { platform: "linkedin", ref: "draft-1", media_attached: true, formatting_intact: true };
const base = (o: any = {}) => ({ action: { surface: "linkedin", text, public: true }, jury: jury(), staging, ...o });

describe("jury-approval-gate", () => {
  test("PASS: public action, two-family PASS jury, hash matches, staged", () => { expectPass(evaluate(base())); });
  test("fail-closed: missing action BLOCKs; public action without jury BLOCKs", () => {
    expect(evaluate({}).verdict).toBe("BLOCK");
    expectBlock(evaluate(base({ jury: undefined })), "R4.7", "jury-missing");
  });
  test("R4.7 BLOCK: jury hash differs from exact action text", () => { expectBlock(evaluate(base({ jury: jury({ text_sha256: sha256("other") }) })), "R4.7", "jury-text-mismatch"); });
  test("R4.5 BLOCK: one lane, same family twice, a split, tiebreaker does not rescue", () => {
    const j = jury();
    expectBlock(evaluate(base({ jury: jury({ stage1: [j.stage1[0]] }) })), "R4.5", "jury-fewer-than-two-lanes");
    expectBlock(evaluate(base({ jury: jury({ stage1: [j.stage1[0], { ...j.stage1[0] }] }) })), "R4.5", "jury-same-family");
    expectBlock(evaluate(base({ jury: jury({ stage1: [j.stage1[0], { ...j.stage1[1], verdict: "FAIL" }], tiebreaker: { family: "anthropic", verdict: "PASS" } }) })), "R4.5", "jury-not-pass");
  });
  test("R4.5 BLOCK: router order free -> paid -> local", () => {
    const s = [{ family: "openai", verdict: "PASS", router_tier: "paid" }, { family: "google", verdict: "PASS", router_tier: "free" }];
    expectBlock(evaluate(base({ jury: jury({ stage1: s }) })), "R4.5", "router-order-skipped");
    expectPass(evaluate(base({ jury: jury({ stage1: s, routers_tried: [{ tier: "free", ok: false }] }) })));
  });
  test("R4.4 BLOCK: non-meaning-preserving fix without approval; facts changed", () => {
    expectBlock(evaluate(base({ fixes: [{ before: "a", after: "b", meaning_preserving: false }] })), "R4.4", "fix-changes-meaning");
    expectBlock(evaluate(base({ original_text: 'Up 30% at "Acme" https://x.com/a', fixed_text: 'Up 40% at "Acme" https://x.com/a' })), "R4.4", "fix-facts-changed");
    expect(factSignature("a 1 b")).toEqual(factSignature("b 1 a"));
  });
  test("R4.6 BLOCK: approval not after jury; asked before jury", () => {
    expectBlock(evaluate(base({ approval: { by: "anand", at: "2026-12-28T09:00:00Z" } })), "R4.6", "approval-before-jury");
    expectBlock(evaluate(base({ asked_owner_at: "2026-12-28T09:00:00Z" })), "R4.6", "asked-before-jury");
    expectPass(evaluate(base({ approval: { by: "anand", at: "2026-12-28T11:00:00Z" }, asked_owner_at: "2026-12-28T10:30:00Z" })));
  });
  test("R2.2 BLOCK: Substack Notes without approval of exact text", () => {
    const b = base({ action: { surface: "substack_notes", text, public: true } });
    expectBlock(evaluate(b), "R2.2", "notes-approval-missing");
    expectPass(evaluate({ ...b, approval: { by: "anand", at: "2026-12-28T11:00:00Z", text_sha256: sha256(text) } }));
  });
  test("R5.8 BLOCK: chat text delivery, missing staging, X without approval card", () => {
    expectBlock(evaluate(base({ action: { surface: "linkedin", text, public: false, delivery: "chat_text" } })), "R5.8", "chat-text-delivery");
    expectBlock(evaluate(base({ staging: undefined, action: { surface: "linkedin", text, public: false } })), "R5.8", "staging-missing");
    expectBlock(evaluate(base({ staging: { ...staging, platform: "x" } })), "R5.8", "x-approval-card-missing");
  });
});
