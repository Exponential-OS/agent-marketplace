#!/usr/bin/env bun
/**
 * group-post-gate — playbook R10.1 .. R10.6 (LinkedIn group posting).
 * Input: { post:{mode, reshares_url, text}, hub_post_url, group:{id, roi_tier, audience_tags, geography, moderation_ok},
 *          campaign:{audience_tags, geography, overlapping_campaigns?}, history, picker_snapshot_ids?, registry_ids?,
 *          selection?:[{id, roi_tier}], authorization?, current_turn_id?, override?, other_group_texts?,
 *          forbidden_terms?, action?, max_hashtags?, now }
 */
import { defineGate, F, normText, wordCount, type Finding } from "../../lib/gate-kit";

const COOLDOWN_MS = 7 * 86400000; // R10.4
const TIER_ORDER = ["tier1_high", "tier2_medium", "tier3_watch"]; // R10.3 selection order
const SF_BAY_BLOCKED = new Set(["india", "austin", "global"]); // R10.3
const WORDS_MIN = 80, WORDS_MAX = 130, WORDS_HARD_CAP = 150; // R10.5
const DEFAULT_MAX_HASHTAGS = 0, HASHTAG_CEILING = 2; // R10.5: 0 by default, never more than 2
const BAD_OPENERS = [/^\s*I am sharing/i, /^\s*I'm sharing/i, /^\s*We are hiring/i];
const BAD_ASKS = [/Repost if/i, /Comment YES/i, /Like if/i];
const SHARE_ASK = /\b(share|tag)\b/i; // INTERPRETATION of "has a share/tag ask"
const MARKDOWN = /\*\*|__|^\s*#{1,6}\s|`|^\s*[-*]\s/m;

const set = (a: any) => new Set((Array.isArray(a) ? a : []).map(String));

export const gate = defineGate({
  slug: "group-post-gate",
  rules: ["R10.1", "R10.2", "R10.3", "R10.4", "R10.5", "R10.6"],
  remediation: "Reshare the hub post with thoughts, reconcile the picker with the registry, pick an eligible un-cooled group, write 80-130 plain words ending in a question, and post only with this turn's authorization.",
  run(input, ctx) {
    const out: Finding[] = [];
    const { post, group, campaign } = input;
    if (!post || !group || !campaign) return [F("R10.1", "input-missing", "post, group and campaign are required (fail closed)")];
    // R10.1
    if (post.mode !== "repost_with_thoughts" || !post.reshares_url || !input.hub_post_url || post.reshares_url !== input.hub_post_url)
      out.push(F("R10.1", "not-reshare-of-hub", "group posts must be Repost-with-thoughts of the hub post (mode repost_with_thoughts, reshares_url equal to hub_post_url)"));
    // R10.2
    if (!Array.isArray(input.picker_snapshot_ids) || !Array.isArray(input.registry_ids)) out.push(F("R10.2", "snapshot-missing", "picker_snapshot_ids and registry_ids are required (fail closed)"));
    else {
      const a = set(input.picker_snapshot_ids), b = set(input.registry_ids);
      if (a.size !== b.size || [...a].some((x) => !b.has(x))) out.push(F("R10.2", "registry-mismatch", "picker snapshot and registry differ; reconcile before posting"));
    }
    // R10.3
    if (group.roi_tier === "pruned_low_roi") out.push(F("R10.3", "pruned-low-roi", `group ${group.id} is pruned_low_roi`, String(group.id)));
    const camp = set(campaign.audience_tags);
    if (!Array.isArray(group.audience_tags) || ![...set(group.audience_tags)].some((t) => camp.has(t))) out.push(F("R10.3", "audience-mismatch", "group audience_tags share nothing with the campaign audience_tags", String(group.id)));
    if (String(campaign.geography).toLowerCase() === "sf_bay" && SF_BAY_BLOCKED.has(String(group.geography).toLowerCase())) out.push(F("R10.3", "geography-mismatch", `sf_bay campaign cannot post to a ${group.geography} group`, String(group.id)));
    if (group.moderation_ok !== true) out.push(F("R10.3", "moderation-not-ok", "group moderation_ok must be true (fail closed)", String(group.id)));
    for (const o of campaign.overlapping_campaigns ?? []) if (set(o?.groups).has(String(group.id))) out.push(F("R10.3", "overlapping-campaign-group", `group ${group.id} is also used by an overlapping campaign`, String(group.id)));
    if (Array.isArray(input.selection)) {
      let last = -1;
      for (const s of input.selection) {
        const r = TIER_ORDER.indexOf(s?.roi_tier);
        if (r < 0 || r < last) { out.push(F("R10.3", "selection-order", `selection must run tier1_high, tier2_medium, tier3_watch (offender ${s?.id})`, String(s?.id))); break; }
        last = r;
      }
    }
    // R10.4
    const turn = input.current_turn_id;
    const overridden = !!turn && input.override?.turn_id === turn;
    if (!Array.isArray(input.history)) out.push(F("R10.4", "history-missing", "history is required (fail closed)"));
    else if (!overridden) for (const h of input.history) {
      const t = Date.parse(h?.at);
      if (String(h?.group_id) === String(group.id) && (Number.isNaN(t) || ctx.now - t < COOLDOWN_MS)) { out.push(F("R10.4", "cooldown", `group ${group.id} was posted to within 7 days (${h?.at})`, String(group.id))); break; }
    }
    // R10.5
    const text = String(post.text ?? "");
    if (!text.trim()) out.push(F("R10.5", "text-missing", "post.text is required (fail closed)"));
    else {
      if ((input.other_group_texts ?? []).some((o: string) => normText(o) === normText(text))) out.push(F("R10.5", "duplicate-text", "copy is identical to another group's text"));
      const first = text.trim().split("\n")[0];
      if (BAD_OPENERS.some((r) => r.test(first))) out.push(F("R10.5", "bad-opener", "line 1 must not start with 'I am sharing' or 'We are hiring'"));
      const n = wordCount(text);
      if (n > WORDS_HARD_CAP) out.push(F("R10.5", "word-hard-cap", `${n} words exceeds the hard cap of ${WORDS_HARD_CAP}`));
      else if (n < WORDS_MIN || n > WORDS_MAX) out.push(F("R10.5", "word-count", `${n} words; must be ${WORDS_MIN}-${WORDS_MAX}`));
      if (!SHARE_ASK.test(text)) out.push(F("R10.5", "no-share-ask", "copy needs a share/tag ask"));
      if (BAD_ASKS.some((r) => r.test(text))) out.push(F("R10.5", "engagement-bait", "copy uses 'Repost if', 'Comment YES' or 'Like if'"));
      if (!/\?["')\]]*\s*$/.test(text.trim())) out.push(F("R10.5", "last-not-question", "the last sentence must be a question"));
      if (MARKDOWN.test(text)) out.push(F("R10.5", "markdown", "copy must be plain text"));
      const tags = (text.match(/(^|\s)#\w+/g) ?? []).length;
      const allowed = Math.min(HASHTAG_CEILING, Number.isFinite(input.max_hashtags) ? Number(input.max_hashtags) : DEFAULT_MAX_HASHTAGS);
      if (tags > allowed) out.push(F("R10.5", "hashtags", `${tags} hashtags; allowed ${allowed}`));
      if (/[\u2013\u2014]/.test(text)) out.push(F("R10.5", "dash", "no em-dash or en-dash"));
      if (!Array.isArray(input.forbidden_terms) || input.forbidden_terms.length === 0) out.push(F("R10.5", "forbidden-terms-missing", "forbidden_terms (glossary internal product names) must be supplied (fail closed)"));
      else for (const t of input.forbidden_terms) if (new RegExp(`\\b${String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) out.push(F("R10.5", "forbidden-term", `copy contains forbidden term "${t}"`, String(t)));
    }
    // R10.6
    if (input.action !== "track" && (!turn || input.authorization?.turn_id !== turn)) out.push(F("R10.6", "unauthorized", "posting needs authorization.turn_id equal to current_turn_id (this turn)"));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
