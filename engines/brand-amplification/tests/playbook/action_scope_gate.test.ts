import { describe, expect, test } from "bun:test";
import { evaluate, evaluateWithProbe } from "../../rules/action-scope-gate/handler";
import { sha256 } from "../../lib/gate-kit";
import { expectBlock, expectPass } from "./_helpers";

const T = "turn-1";
const li = { action: "invite_to_follow_click", standing_approval: "invite_to_follow", surface: "linkedin", tool: "chrome-devtools-mcp", port_9222_up: true, recipient_type: "agent" };

describe("action-scope-gate", () => {
  test("PASS: standing invite click on LinkedIn, port up", () => { expectPass(evaluate(li)); });
  test("PASS: phase post with tab closed and background", () => { expectPass(evaluate({ ...li, tab_closed: true, background_tab: true, phase: "post" })); });
  test("R10.7 BLOCK: DM under invite_to_follow standing approval; unknown standing approval", () => {
    expectBlock(evaluate({ ...li, action: "dm" }), "R10.7", "outside-standing-scope");
    expectBlock(evaluate({ ...li, action: "post", standing_approval: undefined }), "R10.7", "approval-missing");
    expectBlock(evaluate({ ...li, standing_approval: "everything" }), "R10.7", "standing-approval-unknown");
    expectPass(evaluate({ ...li, action: "comment", approval: { by: "anand", turn_id: T } }));
  });
  test("R10.7 BLOCK: action missing (fail closed)", () => { expectBlock(evaluate({ surface: "x" }), "R10.7", "action-missing"); });
  test("R10.8 BLOCK: playwright, port down, port unverified, post-phase tab state", () => {
    expectBlock(evaluate({ ...li, tool: "playwright" }), "R10.8", "wrong-tool");
    expectBlock(evaluate({ ...li, port_9222_up: false }), "R10.8", "port-9222-down");
    expectBlock(evaluate({ ...li, port_9222_up: undefined }), "R10.8", "port-unverified");
    expectBlock(evaluate({ ...li, phase: "post", background_tab: true }), "R10.8", "tab-not-closed");
    expectBlock(evaluate({ ...li, phase: "post", tab_closed: true }), "R10.8", "not-background-tab");
    expectBlock(evaluate({ action: "invite_to_follow_click" }), "R10.8", "surface-missing");
  });
  test("R10.8 probe is injectable and never opens a socket in tests", async () => {
    const down = await evaluateWithProbe({ ...li, port_9222_up: undefined }, async () => false);
    expectBlock(down, "R10.8", "port-9222-down");
    expectPass(await evaluateWithProbe({ ...li, port_9222_up: undefined }, async () => true));
    expectBlock(await evaluateWithProbe({ ...li, port_9222_up: undefined }, async () => { throw new Error("x"); }), "R10.8", "port-9222-down");
    expectPass(await evaluateWithProbe(li, async () => { throw new Error("probe must not run when port_9222_up is supplied"); }));
  });
  test("R14.8 BLOCK: resend without authorization, outside human without per-message approval", () => {
    const base = { action: "send email", surface: "substack", already_published: true, recipient_type: "agent", current_turn_id: T };
    expectBlock(evaluate(base), "R14.8", "resend-unauthorized");
    expectBlock(evaluate({ ...base, resend_authorization: { by: "anand", turn_id: "old", action: "send email" } }), "R14.8", "resend-unauthorized");
    expectPass(evaluate({ ...base, resend_authorization: { by: "anand", turn_id: T, action: "send email" } }));
    const dm = { action: "dm", approval: { by: "anand" }, surface: "x", text: "hello", recipient_type: "human_outside_swarm", current_turn_id: T };
    expectBlock(evaluate(dm), "R14.8", "per-message-approval-missing");
    expectBlock(evaluate({ ...dm, per_message_approval: { text_sha256: sha256("hello"), turn_id: T } }), "R14.8", "people-file-unread");
    expectPass(evaluate({ ...dm, per_message_approval: { text_sha256: sha256("hello"), turn_id: T }, people_file_read: true }));
    expectBlock(evaluate({ ...dm, recipient_type: undefined }), "R14.8", "recipient-type-missing");
    expectBlock(evaluate({ ...dm, recipient_type: "alien" }), "R14.8", "recipient-type-unknown");
  });
  test("non-object input fails closed", () => { expect(evaluate(null as any).verdict).toBe("BLOCK"); });
});
