import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/ops-receipt-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const NOW = "2026-12-28T20:00:00Z";
const receipt = { action: "comment", surface: "linkedin", target_url: "https://x.test/1", ts: NOW, verified: true, brain_log_ref: "log#1", route: "composio" };

describe("ops-receipt-gate", () => {
  test("PASS: pre with fresh question; post with first-route receipt", () => {
    expectPass(evaluate({ phase: "pre", question_key: "q2", approvals_ledger: [{ question_key: "q1" }], decisions: [{}] }));
    expectPass(evaluate({ phase: "post", receipt }));
  });
  test("R14.1 BLOCK: re-ask, multiple decisions, missing ledger/key (fail closed)", () => {
    expectBlock(evaluate({ phase: "pre", question_key: "q1", approvals_ledger: [{ question_key: "q1", reaction: "thumbs_up" }] }), "R14.1", "already-asked");
    expectBlock(evaluate({ phase: "pre", question_key: "q2", approvals_ledger: [], decisions: [{}, {}] }), "R14.1", "multiple-decisions");
    expectBlock(evaluate({ phase: "pre", question_key: "q2" }), "R14.1", "ledger-missing");
    expectBlock(evaluate({ phase: "pre", approvals_ledger: [] }), "R14.1", "question-key-missing");
  });
  test("R14.2 BLOCK: receipt missing, field missing, fallback without reason", () => {
    expectBlock(evaluate({ phase: "post" }), "R14.2", "receipt-missing");
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, target_url: "" } }), "R14.2", "receipt-field-missing");
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, verified: false } }), "R14.2", "receipt-field-missing");
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, route: "ligosocial" }, routes_tried: [{ route: "composio", ok: false }, { route: "linkedin-community-mcp", ok: false }] }), "R14.2", "fallback-reason-missing");
  });
  test("R14.3 BLOCK: later route without earlier failures; unknown route; missing route", () => {
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, route: "ligosocial", fallback_reason: "r" }, routes_tried: [{ route: "composio", ok: false }] }), "R14.3", "earlier-route-not-failed");
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, route: "ligosocial", fallback_reason: "r" } }), "R14.3", "routes-tried-missing");
    expectBlock(evaluate({ phase: "post", receipt: { ...receipt, route: "carrier-pigeon" } }), "R14.3", "route-unknown");
    expectPass(evaluate({ phase: "post", receipt: { ...receipt, route: "linkedin-community-mcp", fallback_reason: "composio down" }, routes_tried: [{ route: "composio", ok: false }] }));
  });
  test("R14.4 BLOCK: browser without reason, and with hubs available but no hub failure", () => {
    const all = ["composio", "linkedin-community-mcp", "ligosocial", "direct-ligosocial"].map((route) => ({ route, ok: false }));
    const b = { phase: "post", receipt: { ...receipt, route: "browser", fallback_reason: "hubs failed" }, routes_tried: all, hubs_available: false };
    expectBlock(evaluate(b), "R14.4", "browser-reason-missing");
    expectPass(evaluate({ ...b, browser_reason: "file picker step" }));
    expectBlock(evaluate({ ...b, browser_reason: "x", hubs_available: true, routes_tried: [] }), "R14.4", "browser-without-hub-failure");
    expectBlock(evaluate({ ...b, browser_reason: "x", hubs_available: undefined }), "R14.4", "hubs-available-missing");
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
