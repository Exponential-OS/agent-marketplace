#!/usr/bin/env bun
/**
 * first-comment-live-receipt-gate — playbook R6.3 (phase post).
 * Input: { post_url, published_at, liked_at, comment_posted_at, comment_url, comment_text_sha256, saved_comment_sha256, brain_log_ref, max_minutes?, now }
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

/** Interpretation of R6.3 "automatically": like and comment within 15 minutes of publish. Overridable via input.max_minutes. */
export const DEFAULT_MAX_MINUTES = 15;
const REQUIRED = ["post_url", "published_at", "liked_at", "comment_posted_at", "comment_url", "comment_text_sha256", "saved_comment_sha256"];

export const gate = defineGate({
  slug: "first-comment-live-receipt-gate",
  rules: ["R6.3"],
  remediation: "After publish: like the post, post the saved jury-passed first comment verbatim within max_minutes, and record post_url, timestamps, comment_url, both hashes and brain_log_ref.",
  run(input, ctx) {
    const out: Finding[] = [];
    for (const k of REQUIRED) if (input[k] === undefined || input[k] === null || input[k] === "") out.push(F("R6.3", "receipt-field-missing", `${k} is required`, k));
    if (!input.brain_log_ref) out.push(F("R6.3", "brain-log-ref-missing", "brain_log_ref is required"));
    const max = input.max_minutes === undefined ? DEFAULT_MAX_MINUTES : Number(input.max_minutes);
    if (!Number.isFinite(max) || max < 0) { out.push(F("R6.3", "max-minutes-invalid", "max_minutes must be a non-negative number")); return out; }
    const pub = Date.parse(String(input.published_at ?? ""));
    if (input.published_at && Number.isNaN(pub)) out.push(F("R6.3", "timestamp-unparseable", "published_at is not a valid timestamp", "published_at"));
    if (!Number.isNaN(pub)) {
      for (const [k, code] of [["liked_at", "like-late"], ["comment_posted_at", "comment-late"]] as const) {
        if (!input[k]) continue;
        const t = Date.parse(String(input[k]));
        if (Number.isNaN(t)) out.push(F("R6.3", "timestamp-unparseable", `${k} is not a valid timestamp`, k));
        else if (t - pub > max * 60_000) out.push(F("R6.3", code, `${k} is ${Math.round((t - pub) / 60_000)} min after publish; the limit is ${max}`, k));
      }
      if (!input.comment_posted_at && ctx.now > pub + max * 60_000) out.push(F("R6.3", "overdue", `no first comment ${Math.round((ctx.now - pub) / 60_000)} min after publish; the limit is ${max}`));
    }
    if (input.comment_text_sha256 && input.saved_comment_sha256 && input.comment_text_sha256 !== input.saved_comment_sha256) out.push(F("R6.3", "comment-text-mismatch", "posted comment hash differs from the saved jury-passed text"));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
