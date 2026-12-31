#!/usr/bin/env bun
/**
 * flywheel-sync-gate — playbook R5.7, R14.7.
 *   R5.7 After an essay update, the canonical and every derived item must carry update.version; stale ones are listed.
 *   R14.7 Flywheel record: shipped[] entries with surface+url, performance present, synced within max_lag_minutes of the event.
 *
 * Input: { update?: {essay_id, version, updated_at}, canonical?: {version}, derived?: [{surface, id, synced_version}],
 *          record?: {campaign, shipped[], performance, synced_at, event_at, source?, merged_into_playbook?}, max_lag_minutes? }
 * Interpretation: R5.7 runs when update/canonical/derived is supplied, R14.7 when `record` is supplied; at least one is required.
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

/** Interpretation of "right away" in the playbook: 15 minutes unless the input overrides it. */
export const DEFAULT_MAX_LAG_MINUTES = 15;
export const BOT_RULE_SOURCE = "brand_management_bot_rule";

export const gate = defineGate({
  slug: "flywheel-sync-gate",
  rules: ["R5.7", "R14.7"],
  remediation: "Re-sync every stale derived item to the updated essay version; record each shipped surface with its URL, add performance, sync the flywheel record within the lag limit, and merge Bot-sourced rules into the playbook.",
  run(input) {
    const out: Finding[] = [];
    const hasSync = input.update !== undefined || input.canonical !== undefined || input.derived !== undefined;
    if (!hasSync && input.record === undefined) out.push(F("R5.7", "input-missing", "supply update/canonical/derived and/or record (fail closed)"));
    if (hasSync) {
      const v = input.update?.version;
      if (v === undefined || v === null || v === "") out.push(F("R5.7", "update-version-missing", "update.version is required"));
      else {
        if (input.canonical?.version !== v) out.push(F("R5.7", "canonical-stale", `canonical version ${input.canonical?.version ?? "missing"} != update version ${v}`));
        if (!Array.isArray(input.derived) || input.derived.length === 0) out.push(F("R5.7", "derived-missing", "derived must list the dependent items (fail closed)"));
        else for (const d of input.derived) if (d?.synced_version !== v) out.push(F("R5.7", "derived-stale", `${d?.surface ?? "?"}/${d?.id ?? "?"} is at ${d?.synced_version ?? "missing"}, needs ${v}`, `${d?.surface}:${d?.id}`));
      }
    }
    const r = input.record;
    if (r !== undefined) {
      if (!r || typeof r !== "object") out.push(F("R14.7", "record-invalid", "record must be an object"));
      else {
        if (!r.campaign) out.push(F("R14.7", "campaign-missing", "record.campaign is required"));
        if (!Array.isArray(r.shipped) || r.shipped.length === 0) out.push(F("R14.7", "shipped-missing", "at least one shipped entry is required"));
        else for (const s of r.shipped) if (!s?.surface || !s?.url) out.push(F("R14.7", "shipped-incomplete", "every shipped entry needs surface and url"));
        if (!r.performance || typeof r.performance !== "object") out.push(F("R14.7", "performance-missing", "performance must be present (an object; it may carry pending_until)"));
        const s = Date.parse(r.synced_at), e = Date.parse(r.event_at);
        if (Number.isNaN(s) || Number.isNaN(e)) out.push(F("R14.7", "time-unparseable", "synced_at and event_at must be parseable timestamps (fail closed)"));
        else {
          const max = typeof input.max_lag_minutes === "number" ? input.max_lag_minutes : DEFAULT_MAX_LAG_MINUTES;
          if (s - e > max * 60000) out.push(F("R14.7", "sync-lag", `synced ${Math.round((s - e) / 60000)} min after the event; limit ${max}`));
        }
        if (r.source === BOT_RULE_SOURCE && r.merged_into_playbook !== true) out.push(F("R14.7", "bot-rule-unmerged", "a Brand Management Bot rule must be merged_into_playbook:true"));
      }
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
