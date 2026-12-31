// follow-loop-gate: R15.1 to R15.10.
import { describe, expect, test } from "bun:test";
import { evaluate, CAPS } from "../../rules/follow-loop-gate/handler";
import { expectBlock, expectPass } from "./_helpers";

const NOW = "2026-12-29T18:00:00Z";
// A LinkedIn engager-loop action (retired 2026-12-30): must always BLOCK.
const li = (o: any = {}) => ({
  mode: "action", now: NOW, platform: "linkedin", action: "invite",
  person: { kind: "person", connected: false, following: false, invite_pending: false, },
  source: { kind: "own_post_engager", engaged_at: "2026-12-25T10:00:00Z", engagement: "comment" },
  in_tracker: false, today: { linkedin_invites: 3, x_follows: 0 }, last_invite_at: "2026-12-29T17:50:00Z",
  route: { used: "linkedin-community-mcp" }, ...o,
});
const x = (o: any = {}) => ({ ...li({ platform: "x", action: "follow", person: { kind: "person", connected: false, following: false, invite_pending: false }, like_post_url: "https://x.com/someone/status/1", last_follow_at: "2026-12-29T17:50:00Z" }), ...o });
// A separate LinkedIn activity (company-page invite, AI & Tech Community invite) is outside the retired loop.
const sep = (o: any = {}) => ({ mode: "action", now: NOW, platform: "linkedin", action: "invite", campaign: "ai_tech_community_invite", today: { linkedin_invites: 3 }, last_invite_at: "2026-12-29T17:50:00Z", ...o });
const ev = (i: any, phase: "pre" | "post" = "pre") => evaluate(i, { phase });

describe("follow-loop-gate", () => {
  test("PASS: X follow plus like; separate LinkedIn invites declared via campaign are out of the retired loop", () => {
    expectPass(ev(x()));
    expectPass(ev(sep()));
    expectPass(ev(sep({ campaign: "company_page_invite", action: "invite_to_follow_click", today: {} })));
  });
  test("R15.3 BLOCK: every LinkedIn engager-loop action is retired (2026-12-30)", () => {
    for (const a of ["invite", "follow", "like"]) for (const degree of [1, 2, 3, "3+", null]) expectBlock(ev(li({ action: a, person: { kind: "person", degree } })), "R15.3", "linkedin-engager-loop-retired");
    expectBlock(ev(li({ campaign: "somethng_else" })), "R15.3", "linkedin-engager-loop-retired");
    expectBlock(ev({ mode: "action", now: NOW, platform: "linkedin", action: "follow" }), "R15.3", "linkedin-engager-loop-retired");
    expectBlock(ev(li({ platform: "tiktok" })), "R15.3", "platform-unknown");
    expectBlock(ev(x({ action: "wave" })), "R15.3", "action-unknown");
  });
  test("R15.1 BLOCK: unknown source, engagement older than 14 days, influencer source needs a comment", () => {
    expectBlock(ev(x({ source: { kind: "random" } })), "R15.1", "source-unknown");
    expectBlock(ev(x({ source: { kind: "own_post_engager", engaged_at: "2026-12-01T00:00:00Z" } })), "R15.1", "engagement-outside-14-days");
    expectBlock(ev(x({ source: { kind: "influencer_commenter", engagement: "like" } })), "R15.1", "influencer-source-needs-comment");
    expectBlock(evaluate({ mode: "bogus" }), "R15.1", "mode-unknown");
    expectPass(ev(x({ source: { kind: "influencer_commenter", engagement: "comment" } })));
  });
  test("R15.2 BLOCK: every exclusion", () => {
    expectBlock(ev(x({ person: { kind: "bot" } })), "R15.2", "not-a-real-person");
    expectBlock(ev(x({ person: { kind: "company", } })), "R15.2", "not-a-real-person");
    expectBlock(ev(x({ person: { kind: "person", connected: true } })), "R15.2", "already-connected");
    expectBlock(ev(x({ person: { kind: "person", following: true, } })), "R15.2", "already-following");
    expectBlock(ev(x({ person: { kind: "person", invite_pending: true, } })), "R15.2", "invite-pending");
    expectBlock(ev(x({ person: { kind: "person", recruiter: true, } })), "R15.2", "recruiter-or-job-search");
    expectBlock(ev(x({ person: { kind: "person", job_search_tie: true, } })), "R15.2", "recruiter-or-job-search");
    expectBlock(ev(x({ person: { kind: "person", off_topic: true, } })), "R15.2", "off-topic");
    expectBlock(ev(x({ in_tracker: true })), "R15.2", "tracker-membership-unchecked");
    expectBlock(ev(x({ in_tracker: undefined })), "R15.2", "tracker-membership-unchecked");
  });
  test("R15.4 BLOCK: separate LinkedIn invites keep the cross-campaign cap, spacing and stop-on-warning", () => {
    expectBlock(ev(sep({ today: { linkedin_invites: CAPS.li_invites } })), "R15.4", "invite-cap");
    expectPass(ev(sep({ today: { linkedin_invites: CAPS.li_invites - 1 } })));
    expectBlock(ev(sep({ today: {} })), "R15.4", "count-missing");
    expectBlock(ev(sep({ last_invite_at: "2026-12-29T17:59:30Z" })), "R15.4", "invite-too-soon");
    expectBlock(ev(sep({ platform_warning: true })), "R15.4", "stop-on-warning");
  });
  test("R15.5 BLOCK: X follow cap, spacing, the paired like, no X invites", () => {
    expectBlock(ev(x({ today: { x_follows: CAPS.x_follows } })), "R15.5", "x-follow-cap");
    expectBlock(ev(x({ last_follow_at: "2026-12-29T17:59:00Z" })), "R15.5", "x-follow-too-soon");
    expectBlock(ev(x({ like_post_url: undefined })), "R15.5", "like-missing");
    expectBlock(ev(x({ today: {} })), "R15.5", "count-missing");
    expectBlock(ev(x({ action: "invite" })), "R15.5", "invite-is-linkedin-only");
  });
  test("R15.6 BLOCK: never unfollow or disconnect for not following back", () => {
    for (const a of ["unfollow", "remove_connection", "unfriend"]) expectBlock(ev(li({ action: a })), "R15.6", "unfollow-forbidden");
    expectBlock(ev(x({ action: "unfollow" })), "R15.6", "unfollow-forbidden");
    expectBlock(ev(sep({ action: "unfollow" })), "R15.6", "unfollow-forbidden");
    expectBlock(evaluate({ mode: "tracker_sweep", now: NOW, rows: [{ date: "2026-12-28", platform: "x", action: "unfollow", person: "p", followed_back: "no" }] }), "R15.6", "unfollow-in-tracker");
  });
  test("R15.7 BLOCK: route order, receipt, tracker row and brain log in the post phase", () => {
    expectBlock(ev(x({ route: { used: "browser" } })), "R15.7", "route-skipped-without-reason");
    expectBlock(ev(x({ route: { used: "bogus" } })), "R15.7", "route-unknown");
    expectPass(ev(x({ route: { used: "ligosocial", higher_failed: [{ route: "linkedin-community-mcp", reason: "MCP returned 403" }] } })));
    const post = { receipt: { id: "r1", verified: true }, tracker_row_appended: true, brain_logged: true };
    expectPass(ev(x(post), "post"));
    expectBlock(ev(x({ ...post, receipt: undefined }), "post"), "R15.7", "receipt-missing");
    expectBlock(ev(x({ ...post, tracker_row_appended: false }), "post"), "R15.7", "tracker-row-missing");
    expectBlock(ev(x({ ...post, brain_logged: false }), "post"), "R15.7", "brain-log-missing");
  });
  test("R15.8 BLOCK: follow-back check overdue after 7 days; invalid values", () => {
    const row = (o: any) => ({ date: "2026-12-20", platform: "linkedin", action: "invite", person: "p", followed_back: "", ...o });
    expectBlock(evaluate({ mode: "tracker_sweep", now: NOW, rows: [row({})] }), "R15.8", "followback-check-overdue");
    expectPass(evaluate({ mode: "tracker_sweep", now: NOW, rows: [row({ followed_back: "yes" }), row({ date: "2026-12-27" })] }));
    expectBlock(evaluate({ mode: "tracker_sweep", now: NOW, rows: [row({ followed_back: "maybe" })] }), "R15.8", "followed-back-invalid");
    expectBlock(evaluate({ mode: "tracker_sweep", now: NOW, rows: [row({ date: "nope" })] }), "R15.8", "row-date-invalid");
    expectBlock(evaluate({ mode: "tracker_sweep", now: NOW }), "R15.8", "rows-missing");
  });
  test("R15.9 BLOCK: weekly report content, low sources must be down-ranked", () => {
    const report = { actions_by: [{ platform: "linkedin", action: "invite", source: "own_post_engager", n: 9 }], followback_rate_by: [{ source: "own_post_engager", platform: "linkedin", yes: 3, checked: 6 }], follower_change: { linkedin: 12, x: 4 }, warnings_or_limits: [], down_ranked: [] };
    expectPass(evaluate({ mode: "weekly_report", report }));
    expectBlock(evaluate({ mode: "weekly_report" }), "R15.9", "report-missing");
    expectBlock(evaluate({ mode: "weekly_report", report: { ...report, actions_by: [] } }), "R15.9", "actions-missing");
    expectBlock(evaluate({ mode: "weekly_report", report: { ...report, followback_rate_by: [{ source: "x" }] } }), "R15.9", "followback-rate-missing");
    expectBlock(evaluate({ mode: "weekly_report", report: { ...report, follower_change: {} } }), "R15.9", "follower-change-missing");
    expectBlock(evaluate({ mode: "weekly_report", report: { ...report, warnings_or_limits: undefined } }), "R15.9", "warnings-missing");
    expectBlock(evaluate({ mode: "weekly_report", report, sources_low_two_weeks: ["similar_post_engager"] }), "R15.9", "low-source-not-down-ranked");
    expectPass(evaluate({ mode: "weekly_report", report: { ...report, down_ranked: ["similar_post_engager"] }, sources_low_two_weeks: ["similar_post_engager"] }));
  });
  test("R15.10 BLOCK: no scheduled or routine-triggered run without Anand's routine approval", () => {
    expectBlock(ev(x({ trigger: "scheduled_routine" })), "R15.10", "routine-not-approved");
    expectBlock(ev(x({ trigger: "scheduled_routine", routine_approval: { by: "bot", at: NOW } })), "R15.10", "routine-not-approved");
    expectPass(ev(x({ trigger: "scheduled_routine", routine_approval: { by: "anand", at: "2026-12-29T00:00:00Z" } })));
    expectPass(ev(x({ trigger: "manual_session" })));
  });
  test("fail closed on bad input", () => {
    expect(evaluate(null as any).verdict).toBe("BLOCK");
    expectBlock(ev({ mode: "action", now: NOW, platform: "x", action: "follow" }), "R15.2", "person-missing");
  });
});
