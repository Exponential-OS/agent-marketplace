import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/retired-surface-guard/handler";
import { expectBlock, expectPass } from "./_helpers";

describe("retired-surface-guard", () => {
  test("PASS: read-only, other source, ligosocialbot owner", () => {
    expectPass(evaluate({ action: "read", actor: "claude", source_path: "/w/linkedin-comments.json" }));
    expectPass(evaluate({ action: "post", actor: "claude", source_path: "/w/queue.json" }));
    expectPass(evaluate({ action: "post", actor: "ligosocialbot", source_path: "/w/linkedin-posts.json", modified_paths: ["/w/linkedin-posts.json"] }));
  });
  test("R7.7 BLOCK: post/comment/reply/connect sourced from a retired file", () => {
    for (const action of ["post", "comment", "reply", "connect"]) expectBlock(evaluate({ action, actor: "claude", source_path: "/w/x/linkedin-comments.json" }), "R7.7", "retired-source");
  });
  test("R7.7 BLOCK: retired file modified by non-owner", () => { expectBlock(evaluate({ action: "read", actor: "claude", modified_paths: ["/a/linkedin-posts.json"] }), "R7.7", "retired-file-modified"); });
  test("R7.7 BLOCK: charter names the retired poster as active", () => {
    expectBlock(evaluate({ action: "read", actor: "claude", charter: "brand-amplification/LINKEDIN-COMMENTS-POSTER.md" }), "R7.7", "retired-charter-active");
    expectPass(evaluate({ action: "read", actor: "claude", charter: { name: "LINKEDIN-COMMENTS-POSTER.md", status: "archived" } }));
  });
  test("R7.7 BLOCK: fail closed on missing actor, unknown action, missing source_path", () => {
    expectBlock(evaluate({ action: "read" }), "R7.7", "actor-missing");
    expectBlock(evaluate({ action: "delete", actor: "claude" }), "R7.7", "action-unknown");
    expectBlock(evaluate({ action: "post", actor: "claude" }), "R7.7", "source-path-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
