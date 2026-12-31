import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/flywheel-order-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const T = (h: number) => ({ published_at: `2026-12-22T${String(h).padStart(2, "0")}:00:00Z` });
const state = { site: T(1), linkedin_article: T(2), linkedin_post: T(3) };

describe("flywheel-order-gate", () => {
  test("PASS: x after the post, with everything required published in order", () => {
    expectPass(evaluate({ state, action: { surface: "x" } }));
  });
  test("R3.1 BLOCK: publishing x before the required linkedin_post is live", () => {
    expectBlock(evaluate({ state: { site: T(1), linkedin_article: T(2), linkedin_post: {} }, action: { surface: "x" } }), "R3.1", "earlier-surface-unpublished");
  });
  test("R3.1 BLOCK: reddit required by input and missing; timestamps out of order", () => {
    expectBlock(evaluate({ state, action: { surface: "instagram" }, required: ["site", "linkedin_article", "linkedin_post", "reddit"] }), "R3.1", "earlier-surface-unpublished");
    expectBlock(evaluate({ state: { ...state, x: T(1) }, action: { surface: "x" } }), "R3.1", "order-violated");
  });
  test("R4.2 BLOCK: linkedin_post action before the article; post timestamp before article", () => {
    expectBlock(evaluate({ state: { site: T(1) }, action: { surface: "linkedin_post" } }), "R4.2", "article-not-first");
    expectBlock(evaluate({ state: { site: T(1), linkedin_article: T(5), linkedin_post: T(4) }, action: { surface: "x" } }), "R4.2", "post-before-article");
  });
  test("fail closed: missing state, missing/unknown action surface, bad input", () => {
    expectBlock(evaluate({ action: { surface: "x" } }), "R3.1", "state-missing");
    expectBlock(evaluate({ state }), "R3.1", "action-surface-missing");
    expectBlock(evaluate({ state, action: { surface: "tiktok" } }), "R3.1", "unknown-surface");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
