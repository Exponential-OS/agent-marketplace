#!/usr/bin/env bun
/**
 * follow-loop-gate: playbook R15.1 to R15.10 (follower-growth loop, approved by Anand 2026-12-28).
 * Modes (input.mode):
 *   "action"        (default) pre/post gate for ONE invite, follow or like. R15.1 to R15.7, R15.10.
 *   "tracker_sweep" the 7-day follow-back check over tracker rows. R15.8.
 *   "weekly_report" the Monday report content. R15.9.
 * 2026-12-30: the LinkedIn engager loop was retired (LinkedIn Premium automated follow); only the X follow plus like loop remains.
 * Interpretations (named constants, no number in the spec): minimum spacing 60 s between LinkedIn invites ("about 1 minute apart"), 180 s between X follows ("several minutes apart"), 14-day engagement window, 7-day check.
 * The gate never performs an action and never schedules anything; creating a routine stays Anand's decision (R15.10).
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

export const CAPS = { li_invites: 15, x_follows: 30 };
export const SPACING_S = { li_invite: 60, x_follow: 180 };
/** LinkedIn activities outside the retired engager loop (company-page invites R10.7, AI & Tech Community invites). */
export const SEPARATE_LINKEDIN = ["company_page_invite", "ai_tech_community_invite"];
const WINDOW_DAYS = 14, CHECK_DAYS = 7, DAY = 86400000;
const SOURCES = ["own_post_engager", "similar_post_engager", "influencer_commenter"];
const ROUTES = ["linkedin-community-mcp", "ligosocial", "browser"];
const ms = (s: any) => { const t = Date.parse(String(s ?? "")); return Number.isNaN(t) ? null : t; };

function action(input: any, now: number, phase: "pre" | "post"): Finding[] {
  const out: Finding[] = [];
  const platform = String(input.platform ?? ""), act = String(input.action ?? "");
  const person = input.person, src = input.source;
  if (!["linkedin", "x"].includes(platform)) out.push(F("R15.3", "platform-unknown", "platform must be linkedin or x"));
  // R15.10: a scheduled or routine-triggered run needs Anand's go
  if (input.trigger === "scheduled_routine") {
    const ra = input.routine_approval;
    if (!ra || String(ra.by).toLowerCase() !== "anand" || ms(ra.at) === null) out.push(F("R15.10", "routine-not-approved", "the loop is approved but turning it into a scheduled routine is NOT; no scheduled run without routine_approval {by:'anand', at}"));
  }
  // R15.6: never unfollow / churn
  if (/unfollow|remove_connection|unfriend|disconnect/.test(act)) { out.push(F("R15.6", "unfollow-forbidden", "never unfollow or disconnect because someone did not follow back; no follow/unfollow churn")); return out; }
  // R15.3 (retired 2026-12-30): the LinkedIn engager loop is gone (LinkedIn Premium automated follow replaced it).
  // Separate LinkedIn activities are not this loop: they must declare input.campaign and are only held to the
  // standing cross-campaign invite cap, spacing and stop-on-warning (R15.4). Anything else on LinkedIn is blocked.
  if (platform === "linkedin") {
    if (!SEPARATE_LINKEDIN.includes(String(input.campaign ?? ""))) return out.concat(F("R15.3", "linkedin-engager-loop-retired", `the LinkedIn engager loop (inviting 2nd-degree contacts, following 3rd-degree and beyond) was retired 2026-12-30 in favor of LinkedIn Premium automated follow; no BAE LinkedIn invite or follow of engagers. Separate activities must declare input.campaign as one of ${SEPARATE_LINKEDIN.join(", ")}`));
    if (input.platform_warning === true) out.push(F("R15.4", "stop-on-warning", "LinkedIn showed a warning, captcha or invitation-limit notice: stop immediately"));
    if (act === "invite") {
      const n = Number(input.today?.linkedin_invites);
      if (!(n >= 0)) out.push(F("R15.4", "count-missing", "today.linkedin_invites (across ALL LinkedIn invite campaigns) is required"));
      else if (n + 1 > CAPS.li_invites) out.push(F("R15.4", "invite-cap", `${n} invites already today; the cap is ${CAPS.li_invites} across all LinkedIn invite campaigns`));
      const t = ms(input.last_invite_at);
      if (t !== null && (now - t) / 1000 < SPACING_S.li_invite) out.push(F("R15.4", "invite-too-soon", `invites must be about ${SPACING_S.li_invite}s apart`));
    }
    return out;
  }
  if (!["invite", "follow", "like"].includes(act)) out.push(F("R15.3", "action-unknown", "action must be invite, follow or like"));
  if (!person || typeof person !== "object") return out.concat(F("R15.2", "person-missing", "person {kind, connected, following, invite_pending} is required (fail closed)"));
  // R15.1 sources
  if (!src || !SOURCES.includes(String(src.kind))) out.push(F("R15.1", "source-unknown", `source.kind must be one of ${SOURCES.join(", ")}`));
  else if (src.kind === "own_post_engager") {
    const t = ms(src.engaged_at);
    if (t === null || now - t > WINDOW_DAYS * DAY || t > now + 60000) out.push(F("R15.1", "engagement-outside-14-days", "source 1 is people who engaged with his posts in the last 14 days"));
  }
  if (src && src.kind === "influencer_commenter" && src.engagement !== "comment") out.push(F("R15.1", "influencer-source-needs-comment", "source 3 is thoughtful COMMENTERS on influencer posts, not likers"));
  // R15.2 exclusions
  if (String(person.kind) !== "person") out.push(F("R15.2", "not-a-real-person", `kind "${person.kind}" (bots, automated accounts, company pages and spam are excluded)`));
  if (person.connected === true) out.push(F("R15.2", "already-connected", "already connected"));
  if (person.following === true) out.push(F("R15.2", "already-following", "already following"));
  if (person.invite_pending === true) out.push(F("R15.2", "invite-pending", "an invite is already pending"));
  if (person.recruiter === true || person.job_search_tie === true) out.push(F("R15.2", "recruiter-or-job-search", "recruiters and anyone tied to his job search are excluded"));
  if (person.off_topic === true) out.push(F("R15.2", "off-topic", "off-topic commenters (congratulations-only, jokes, unrelated) are excluded"));
  if (input.in_tracker !== false) out.push(F("R15.2", "tracker-membership-unchecked", "in_tracker must be false: anyone already in tracker.csv is excluded (true or missing blocks)"));
  const today = input.today ?? {};
  const since = (k: string) => { const t = ms(input[k]); return t === null ? Infinity : (now - t) / 1000; };
  if (platform === "x") {
    if (act === "invite") out.push(F("R15.5", "invite-is-linkedin-only", "X has Follow plus like, no invite"));
    if (act === "follow") {
      const n = Number(today.x_follows);
      if (!(n >= 0)) out.push(F("R15.5", "count-missing", "today.x_follows is required"));
      else if (n + 1 > CAPS.x_follows) out.push(F("R15.5", "x-follow-cap", `${n} X follows already today; the cap is about ${CAPS.x_follows}`));
      if (since("last_follow_at") < SPACING_S.x_follow) out.push(F("R15.5", "x-follow-too-soon", `X follows must be several minutes apart (at least ${SPACING_S.x_follow}s), never one burst`));
      if (!String(input.like_post_url ?? "").startsWith("https://x.com/")) out.push(F("R15.5", "like-missing", "an X follow is paired with a like on one of their recent relevant posts (like_post_url)"));
    }
  }
  // R15.7 route and receipts
  const r = input.route;
  if (!r || !ROUTES.includes(String(r.used))) out.push(F("R15.7", "route-unknown", `route.used must be one of ${ROUTES.join(", ")}`));
  else {
    const higher = ROUTES.slice(0, ROUTES.indexOf(r.used));
    const failed: any[] = Array.isArray(r.higher_failed) ? r.higher_failed : [];
    for (const h of higher) if (!failed.some((f) => f?.route === h && String(f?.reason ?? "").trim())) out.push(F("R15.7", "route-skipped-without-reason", `route ${h} was not tried or its failure has no reason; order is ${ROUTES.join(" then ")}`, h));
  }
  if (phase === "post") {
    if (!input.receipt || input.receipt.verified !== true || !String(input.receipt.id ?? "").trim()) out.push(F("R15.7", "receipt-missing", "post: a verified action receipt is required"));
    if (input.tracker_row_appended !== true) out.push(F("R15.7", "tracker-row-missing", "post: append one tracker row per action"));
    if (input.brain_logged !== true) out.push(F("R15.7", "brain-log-missing", "post: log the action to the xOS brain"));
  }
  return out;
}

function sweep(input: any, now: number): Finding[] {
  const out: Finding[] = [];
  const rows: any[] = Array.isArray(input.rows) ? input.rows : [];
  if (!Array.isArray(input.rows)) return [F("R15.8", "rows-missing", "rows[] is required (fail closed)")];
  rows.forEach((r, i) => {
    const t = ms(r?.date);
    if (t === null) { out.push(F("R15.8", "row-date-invalid", `row ${i + 1} has no valid date`)); return; }
    const fb = String(r?.followed_back ?? "").trim().toLowerCase();
    if (fb && !["yes", "no"].includes(fb)) out.push(F("R15.8", "followed-back-invalid", `row ${i + 1}: followed_back must be yes or no, got "${r.followed_back}"`));
    if (now - t >= CHECK_DAYS * DAY && !fb) out.push(F("R15.8", "followback-check-overdue", `row ${i + 1} (${r.platform} ${r.action} ${r.person}) is 7+ days old with followed_back blank`));
    if (/unfollow/i.test(String(r?.action ?? "")) || /unfollow/i.test(String(r?.status ?? ""))) out.push(F("R15.6", "unfollow-in-tracker", `row ${i + 1} records an unfollow; later unfollows are information only, never an action`));
  });
  return out;
}

function report(input: any): Finding[] {
  const out: Finding[] = [], r = input.report;
  if (!r || typeof r !== "object") return [F("R15.9", "report-missing", "report object is required (fail closed)")];
  if (!Array.isArray(r.actions_by) || !r.actions_by.length) out.push(F("R15.9", "actions-missing", "report.actions_by[] (platform, action, source counts for the past 7 days) is required"));
  if (!Array.isArray(r.followback_rate_by) || r.followback_rate_by.some((x: any) => !(x?.checked >= 0) || !(x?.yes >= 0) || !x?.source || !x?.platform)) out.push(F("R15.9", "followback-rate-missing", "report.followback_rate_by[] needs {source, platform, yes, checked} for rows that reached 7 days"));
  if (!r.follower_change || typeof r.follower_change.linkedin !== "number" || typeof r.follower_change.x !== "number") out.push(F("R15.9", "follower-change-missing", "report.follower_change {linkedin, x} over the week is required"));
  if (!Array.isArray(r.warnings_or_limits)) out.push(F("R15.9", "warnings-missing", "report.warnings_or_limits[] is required (empty array if none)"));
  const low: any[] = Array.isArray(input.sources_low_two_weeks) ? input.sources_low_two_weeks : [];
  const dr: string[] = Array.isArray(r.down_ranked) ? r.down_ranked.map(String) : [];
  for (const s of low) if (!dr.includes(String(s))) out.push(F("R15.9", "low-source-not-down-ranked", `source "${s}" has had a low follow-back rate for two weeks; drop or down-rank it and shift volume to the best source`, String(s)));
  return out;
}

export const gate = defineGate({
  slug: "follow-loop-gate",
  rules: ["R15.1", "R15.2", "R15.3", "R15.4", "R15.5", "R15.6", "R15.7", "R15.8", "R15.9", "R15.10"],
  remediation: "The LinkedIn engager loop is retired (LinkedIn Premium automated follow does it); do not invite or follow on LinkedIn from here. For X: pick targets only from the three sources, exclude bots, companies, recruiters, off-topic and anyone already tracked, Follow plus like within the cap and spacing, never unfollow, use the route order with receipts, and do not run anything on a schedule until Anand approves the routine.",
  run(input, ctx) {
    const mode = String(input.mode ?? "action");
    if (mode === "tracker_sweep") return sweep(input, ctx.now);
    if (mode === "weekly_report") return report(input);
    if (mode !== "action") return [F("R15.1", "mode-unknown", "mode must be action, tracker_sweep or weekly_report")];
    return action(input, ctx.now, ctx.phase);
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
