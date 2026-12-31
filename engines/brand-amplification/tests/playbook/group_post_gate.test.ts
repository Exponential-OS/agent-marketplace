import { describe, expect, test } from "bun:test";
import { evaluate } from "../../rules/group-post-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const NOW = "2026-12-28T20:00:00Z";
const HUB = "https://www.linkedin.com/posts/thewhyman_hub";
// ~100 words, plain, ends in a question, has a share ask.
const BODY = Array.from({ length: 9 }, (_, i) => `Builders keep telling me that shipping small beats planning big, and group ${i} members know it better than anyone.`).join(" ").split(" ").slice(0, 98).join(" ") + " Tag a friend who ships weekly. What is the one habit that keeps your team moving?";
const good = (over: any = {}) => ({
  now: NOW, current_turn_id: "t7", authorization: { turn_id: "t7" }, hub_post_url: HUB,
  post: { mode: "repost_with_thoughts", reshares_url: HUB, text: BODY },
  group: { id: "g1", roi_tier: "tier1_high", audience_tags: ["ai", "founders"], geography: "global_ok", moderation_ok: true },
  campaign: { audience_tags: ["ai"], geography: "us", overlapping_campaigns: [{ groups: ["g9"] }] },
  history: [{ group_id: "g1", at: "2026-12-10T00:00:00Z" }, { group_id: "g2", at: "2026-12-27T00:00:00Z" }],
  picker_snapshot_ids: ["g1", "g2"], registry_ids: ["g2", "g1"], forbidden_terms: ["Co-Dialectic"], other_group_texts: ["something else"], ...over,
});
const withText = (text: string) => good({ post: { ...good().post, text } });

describe("group-post-gate", () => {
  test("PASS: clean reshare to an eligible, cooled group with this turn's authorization", () => { expectPass(evaluate(good())); });
  test("R10.1 BLOCK: standalone post or reshare of a different URL", () => {
    expectBlock(evaluate(good({ post: { ...good().post, mode: "standalone" } })), "R10.1", "not-reshare-of-hub");
    expectBlock(evaluate(good({ post: { ...good().post, reshares_url: "https://x.example/other" } })), "R10.1", "not-reshare-of-hub");
  });
  test("R10.2 BLOCK: picker and registry differ; snapshot missing", () => {
    expectBlock(evaluate(good({ registry_ids: ["g1"] })), "R10.2", "registry-mismatch");
    expectBlock(evaluate(good({ picker_snapshot_ids: undefined })), "R10.2", "snapshot-missing");
  });
  test("R10.3 BLOCK: pruned, no audience overlap, geography, moderation, overlapping campaign, tier order", () => {
    const g = (o: any) => good({ group: { ...good().group, ...o } });
    expectBlock(evaluate(g({ roi_tier: "pruned_low_roi" })), "R10.3", "pruned-low-roi");
    expectBlock(evaluate(g({ audience_tags: ["cooking"] })), "R10.3", "audience-mismatch");
    expectBlock(evaluate({ ...g({ geography: "India" }), campaign: { ...good().campaign, geography: "sf_bay" } }), "R10.3", "geography-mismatch");
    expectBlock(evaluate(g({ moderation_ok: false })), "R10.3", "moderation-not-ok");
    expectBlock(evaluate({ ...good(), campaign: { ...good().campaign, overlapping_campaigns: [{ groups: ["g1"] }] } }), "R10.3", "overlapping-campaign-group");
    expectBlock(evaluate(good({ selection: [{ id: "a", roi_tier: "tier2_medium" }, { id: "b", roi_tier: "tier1_high" }] })), "R10.3", "selection-order");
    expectPass(evaluate(good({ selection: [{ id: "a", roi_tier: "tier1_high" }, { id: "b", roi_tier: "tier3_watch" }] })));
  });
  test("R10.4 BLOCK: posted within 7 days unless override is for this turn", () => {
    const history = [{ group_id: "g1", at: "2026-12-24T00:00:00Z" }];
    expectBlock(evaluate(good({ history })), "R10.4", "cooldown");
    expectBlock(evaluate(good({ history, override: { turn_id: "old" } })), "R10.4", "cooldown");
    expectPass(evaluate(good({ history, override: { turn_id: "t7" } })));
    expectBlock(evaluate(good({ history: undefined })), "R10.4", "history-missing");
  });
  test("R10.5 BLOCK: word counts, opener, duplicate, asks, last sentence, markdown, hashtags, dashes, forbidden terms", () => {
    expectBlock(evaluate(withText("Short post. Tag a friend. Ready?")), "R10.5", "word-count");
    expectBlock(evaluate(withText(BODY + " " + BODY.split(" ").slice(0, 40).join(" ") + " Why?")), "R10.5", "word-hard-cap");
    expectBlock(evaluate(withText("I am sharing " + BODY)), "R10.5", "bad-opener");
    expectBlock(evaluate({ ...good(), other_group_texts: [BODY] }), "R10.5", "duplicate-text");
    expectBlock(evaluate(withText(BODY.replace("Tag a friend", "Ship it"))), "R10.5", "no-share-ask");
    expectBlock(evaluate(withText(BODY.replace("Tag a friend", "Like if you agree, tag a friend"))), "R10.5", "engagement-bait");
    expectBlock(evaluate(withText(BODY.replace(/\?$/, "."))), "R10.5", "last-not-question");
    expectBlock(evaluate(withText("**Bold** " + BODY)), "R10.5", "markdown");
    expectBlock(evaluate(withText(BODY + " #ai")), "R10.5", "hashtags");
    expectPass(evaluate({ ...withText(BODY.replace("?", " #ai?")), max_hashtags: 1 }));
    expectBlock(evaluate({ ...withText(BODY + " #a #b #c?"), max_hashtags: 9 }), "R10.5", "hashtags");
    expectBlock(evaluate(withText(BODY.replace("weekly", "weekly \u2014 always"))), "R10.5", "dash");
    expectBlock(evaluate(withText(BODY.replace("Builders", "Co-Dialectic builders"))), "R10.5", "forbidden-term");
    expectBlock(evaluate(good({ forbidden_terms: undefined })), "R10.5", "forbidden-terms-missing");
  });
  test("R10.6 BLOCK: posting without this turn's authorization; track is read-only", () => {
    expectBlock(evaluate(good({ authorization: { turn_id: "t6" } })), "R10.6", "unauthorized");
    expectBlock(evaluate(good({ authorization: undefined })), "R10.6", "unauthorized");
    expect(evaluate(good({ authorization: undefined, action: "track" })).findings.some((f) => f.rule_id === "R10.6")).toBe(false);
  });
  test("fail closed: missing post/group/campaign; non-object", () => {
    expectBlock(evaluate({ now: NOW }), "R10.1", "input-missing");
    expect(evaluate(null as any).verdict).toBe("BLOCK");
  });
});
