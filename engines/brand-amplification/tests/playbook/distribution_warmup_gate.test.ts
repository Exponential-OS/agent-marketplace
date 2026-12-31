import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/distribution-warmup-gate/handler";
import { sha256 } from "../../lib/gate-kit";
import { expectBlock, expectPass } from "./_helpers";

const NOW = "2026-12-28T20:00:00Z";
const TEXT = "New post is up. The LinkedIn AI & Tech Community is a group of builders sharing what works. Worth a read.";
const good = (over: any = {}) => ({
  post: { value_tier: "high" }, now: NOW,
  all_groups: [{ id: "g1", fits: true }, { id: "g2", fits: true }, { id: "g3", fits: false }],
  send_plan: { groups: ["g1", "g2"], sends: ["g1", "g2"].map((g) => ({ group_id: g, text: TEXT, approval: { by: "anand", text_sha256: sha256(TEXT) } })) },
  history: [{ group_id: "g1", at: "2026-12-26T00:00:00Z" }, { group_id: "g3", at: "2026-12-27T00:00:00Z" }],
  pitch_form: { reason: "timely_news" }, ...over,
});

describe("distribution-warmup-gate", () => {
  test("PASS: high value, every fitting group, within cap, approved, explained, timely_news", () => { expectPass(evaluate(good())); });
  test("R9.1 BLOCK: value tier is not high", () => { expectBlock(evaluate(good({ post: { value_tier: "medium" } })), "R9.1", "not-high-value"); });
  test("R9.2 BLOCK: fitting group omitted", () => {
    expectBlock(evaluate(good({ send_plan: { ...good().send_plan, groups: ["g1"] } })), "R9.2", "fitting-group-omitted");
  });
  test("R9.2 BLOCK: weekly cap exceeded (7-day history + planned); max_per_week overridable", () => {
    const history = [{ group_id: "g1", at: "2026-12-24T00:00:00Z" }, { group_id: "g1", at: "2026-12-26T00:00:00Z" }];
    expectBlock(evaluate(good({ history })), "R9.2", "weekly-cap-exceeded");
    expectPass(evaluate(good({ history, max_per_week: 3 })));
    expectPass(evaluate(good({ history: [{ group_id: "g1", at: "2026-12-10T00:00:00Z" }] })));
  });
  test("R9.2 BLOCK: send lacks approval of the exact text", () => {
    const sends = [{ group_id: "g1", text: TEXT, approval: { by: "anand", text_sha256: sha256("other") } }, { group_id: "g2", text: TEXT, approval: { by: "anand", text_sha256: sha256(TEXT) } }];
    expectBlock(evaluate(good({ send_plan: { groups: ["g1", "g2"], sends } })), "R9.2", "send-unapproved");
  });
  test("R9.3 BLOCK: community named without an explanatory clause; parenthetical of 5+ words passes", () => {
    const bare = "Join the LinkedIn AI & Tech Community today for the conversation.";
    const mk = (t: string) => good({ text: t, send_plan: { groups: ["g1", "g2"], sends: ["g1", "g2"].map((g) => ({ group_id: g, text: t, approval: { by: "anand", text_sha256: sha256(t) } })) } });
    expectBlock(evaluate(mk(bare)), "R9.3", "community-unexplained");
    expectPass(evaluate(mk("Join the LinkedIn AI & Tech Community (a place where builders trade notes) today.")));
  });
  test("R9.4 BLOCK: scheduled_post or missing reason", () => {
    expectBlock(evaluate(good({ pitch_form: { reason: "scheduled_post" } })), "R9.4", "pitch-reason");
    expectBlock(evaluate(good({ pitch_form: undefined })), "R9.4", "pitch-reason");
    expectPass(evaluate(good({ pitch_form: { reason: "community_prompt" } })));
  });
  test("fail closed: missing plan, history or text; non-object", () => {
    expectBlock(evaluate({ post: { value_tier: "high" }, pitch_form: { reason: "timely_news" }, now: NOW }), "R9.2", "plan-missing");
    expectBlock(evaluate(good({ history: undefined })), "R9.2", "plan-missing");
    expectBlock(evaluate(good({ send_plan: { groups: ["g1", "g2"] } })), "R9.3", "text-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
