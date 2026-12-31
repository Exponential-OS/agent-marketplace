import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/first-comment-live-receipt-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const r = (o: any = {}) => ({ post_url: "https://linkedin.com/p/1", published_at: "2026-12-28T16:00:00Z", liked_at: "2026-12-28T16:02:00Z", comment_posted_at: "2026-12-28T16:05:00Z", comment_url: "https://linkedin.com/c/1", comment_text_sha256: "abc", saved_comment_sha256: "abc", brain_log_ref: "log#1", now: "2026-12-28T16:10:00Z", ...o });
describe("first-comment-live-receipt-gate", () => {
  test("PASS: complete receipt inside the window", () => { expectPass(evaluate(r(), { phase: "post" })); });
  test("R6.3 BLOCK: missing fields and missing brain_log_ref (fail closed)", () => {
    expectBlock(evaluate(r({ comment_url: undefined }), { phase: "post" }), "R6.3", "receipt-field-missing");
    expectBlock(evaluate(r({ brain_log_ref: undefined }), { phase: "post" }), "R6.3", "brain-log-ref-missing");
    expect(evaluate({}, { phase: "post" }).verdict).toBe("BLOCK");
  });
  test("R6.3 BLOCK: like late, comment late, hash mismatch", () => {
    expectBlock(evaluate(r({ liked_at: "2026-12-28T16:30:00Z" }), { phase: "post" }), "R6.3", "like-late");
    expectBlock(evaluate(r({ comment_posted_at: "2026-12-28T16:40:00Z" }), { phase: "post" }), "R6.3", "comment-late");
    expectBlock(evaluate(r({ comment_text_sha256: "zzz" }), { phase: "post" }), "R6.3", "comment-text-mismatch");
    expectPass(evaluate(r({ liked_at: "2026-12-28T16:30:00Z", max_minutes: 45, comment_posted_at: "2026-12-28T16:40:00Z" }), { phase: "post" }));
  });
  test("R6.3 BLOCK: overdue with no comment yet", () => {
    expectBlock(evaluate(r({ comment_posted_at: undefined, comment_url: undefined, now: "2026-12-28T17:00:00Z" }), { phase: "post" }), "R6.3", "overdue");
  });
  test("R6.3 BLOCK: unparseable time", () => { expectBlock(evaluate(r({ published_at: "soon" }), { phase: "post" }), "R6.3", "timestamp-unparseable"); });
});
