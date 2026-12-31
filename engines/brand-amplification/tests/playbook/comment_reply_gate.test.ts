import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/comment-reply-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const words = "This is a thoughtful point about harnesses and why governance layers beat clever prompts over time.";
const nc = (o: any = {}) => ({ kind: "network_comment", text: words, target: { influencer: true }, liked_target_at: "2026-12-28T10:00:00Z", commented_at: "2026-12-28T10:05:00Z", ...o });
const reply = (o: any = {}) => ({ kind: "reply", text: "Thanks, agreed.", liked_comment_at: "2026-12-28T10:00:00Z", replied_at: "2026-12-28T10:05:00Z", jury: { verdict: "PASS", families: ["openai", "google"] }, approval: { by: "anand" }, ...o });
describe("comment-reply-gate", () => {
  test("PASS: network comment, reply", () => { expectPass(evaluate(nc())); expectPass(evaluate(reply())); });
  test("fail closed: unknown kind, missing target", () => {
    expectBlock(evaluate({ kind: "dm", text: "x" }), "R7.1", "kind-unknown");
    expectBlock(evaluate(nc({ target: undefined })), "R7.1", "target-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
  test("R7.1 BLOCK: ineligible target, short comment, pitch", () => {
    expectBlock(evaluate(nc({ target: { influencer: false, communities: [] } })), "R7.1", "target-not-eligible");
    expectPass(evaluate(nc({ target: { communities: ["LinkedIn AI & Tech Community"] } })));
    expectBlock(evaluate(nc({ text: "Great post" })), "R7.1", "comment-too-short");
    expectBlock(evaluate(nc({ text: words + " DM me for more." })), "R7.1", "pitch-phrase");
  });
  test("R7.2 BLOCK: Gut Hunch without coming soon, or with a URL", () => {
    expectBlock(evaluate(reply({ text: "Try Gut Hunch now" })), "R7.2", "gut-hunch-not-coming-soon");
    expectBlock(evaluate(reply({ text: "Gut Hunch is coming soon https://x.com" })), "R7.2", "gut-hunch-url");
    expectPass(evaluate(reply({ text: "Gut Hunch is coming soon." })));
  });
  test("R7.4 BLOCK: like not first, reply without jury or approval, SLA breach on post sweep", () => {
    expectBlock(evaluate(nc({ liked_target_at: "2026-12-28T10:10:00Z" })), "R7.4", "like-not-first");
    expectBlock(evaluate(nc({ liked_target_at: undefined })), "R7.4", "order-unproven");
    expectBlock(evaluate(reply({ jury: { verdict: "PASS", families: ["openai"] } })), "R7.4", "reply-jury-missing");
    expectBlock(evaluate(reply({ approval: undefined })), "R7.4", "reply-approval-missing");
    const sla = { unreacted_comments: [{ id: "c1", received_at: "2026-12-28T10:00:00Z" }], now: "2026-12-28T11:00:00Z" };
    expectBlock(evaluate(nc(sla), { phase: "post" }), "R7.4", "react-sla-breached");
    expectPass(evaluate(nc({ ...sla, now: "2026-12-28T10:10:00Z" }), { phase: "post" }));
  });
  test("R7.5 BLOCK: Go Bears unverified, verified Berkeley missing greeting, Googler unverified", () => {
    expectBlock(evaluate(nc({ text: "Go Bears! " + words })), "R7.5", "go-bears-unverified");
    const rec = { affiliations: ["UC Berkeley"], affiliation_evidence: "network/people/x.json" };
    expectBlock(evaluate(nc({ recipient: rec })), "R7.5", "go-bears-missing");
    expectPass(evaluate(nc({ recipient: rec, text: "Go Bears! " + words })));
    expectBlock(evaluate(nc({ text: words + " fellow Googler here" })), "R7.5", "googler-unverified");
    expectPass(evaluate(nc({ text: words + " fellow Googler here", recipient: { employer: "Google", employer_evidence: "people file" } })));
  });
  test("R7.6 BLOCK: hijack without PASS receipt", () => {
    expectBlock(evaluate({ kind: "hijack", text: "x" }), "R7.6", "hijack-receipt-missing");
    expectPass(evaluate({ kind: "hijack", text: "x", hijack_gate_receipt: { verdict: "PASS", ref: "r1" } }));
  });
});
