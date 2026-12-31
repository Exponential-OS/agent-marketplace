#!/usr/bin/env bun
/**
 * comment-reply-gate — playbook R7.1, R7.2, R7.4, R7.5, R7.6.
 * Input: { kind:"network_comment"|"reply"|"hijack", text, target?, recipient?, liked_target_at?, commented_at?, liked_comment_at?, replied_at?,
 *          jury?, approval?, unreacted_comments?, hijack_gate_receipt?, react_sla_minutes? }
 */
import { defineGate, F, urlsIn, wordCount, type Finding } from "../../lib/gate-kit";

export const KINDS = ["network_comment", "reply", "hijack"];
export const MIN_COMMENT_WORDS = 12;
export const PITCH = ["check out my", "dm me", "book a call", "link in bio", "subscribe", "follow me"];
export const COMMUNITY = "LinkedIn AI & Tech Community";
/** Interpretation of R7.4 "right away": 30 minutes. Overridable via input.react_sla_minutes. */
export const DEFAULT_REACT_SLA_MINUTES = 30;
const ms = (s: any) => { const t = Date.parse(String(s ?? "")); return Number.isNaN(t) ? null : t; };

export const gate = defineGate({
  slug: "comment-reply-gate",
  rules: ["R7.1", "R7.2", "R7.4", "R7.5", "R7.6"],
  remediation: "Like first, then write a substantive (12+ word, non-pitch) comment on an influencer or community post; replies need a two-family jury and approval; verify Berkeley or Google evidence before the greeting; hijacks need a PASS hijack gate receipt.",
  run(input, ctx) {
    const out: Finding[] = [];
    const kind = String(input.kind ?? "");
    const text = String(input.text ?? "");
    if (!KINDS.includes(kind)) return [F("R7.1", "kind-unknown", `kind must be one of ${KINDS.join(", ")}`)];
    if (!text.trim()) out.push(F("R7.1", "text-missing", "text is required"));
    const lower = text.toLowerCase();
    // R7.1
    if (kind === "network_comment") {
      const t = input.target;
      if (!t || typeof t !== "object") out.push(F("R7.1", "target-missing", "network comments need a target {influencer, communities}"));
      else if (t.influencer !== true && !(Array.isArray(t.communities) && t.communities.includes(COMMUNITY))) out.push(F("R7.1", "target-not-eligible", `target must be an influencer or in the "${COMMUNITY}"`));
      if (wordCount(text) < MIN_COMMENT_WORDS) out.push(F("R7.1", "comment-too-short", `comment has ${wordCount(text)} words; at least ${MIN_COMMENT_WORDS} are required`));
      for (const p of PITCH) if (lower.includes(p)) out.push(F("R7.1", "pitch-phrase", `comment contains pitch phrase "${p}"`, p));
    }
    // R7.2
    if (/gut\s*hunch/i.test(text)) {
      if (!/coming soon/i.test(text)) out.push(F("R7.2", "gut-hunch-not-coming-soon", "text mentioning Gut Hunch must say 'coming soon'"));
      if (urlsIn(text).length) out.push(F("R7.2", "gut-hunch-url", "text mentioning Gut Hunch must not contain a URL"));
    }
    // R7.4
    const order = (a: any, b: any, la: string, lb: string) => { const x = ms(a), y = ms(b); if (x === null || y === null) out.push(F("R7.4", "order-unproven", `${la} and ${lb} must both be valid timestamps`)); else if (x >= y) out.push(F("R7.4", "like-not-first", `${la} must be earlier than ${lb}`)); };
    if (kind === "network_comment") order(input.liked_target_at, input.commented_at, "liked_target_at", "commented_at");
    if (kind === "reply") {
      order(input.liked_comment_at, input.replied_at, "liked_comment_at", "replied_at");
      const j = input.jury;
      const fams = Array.isArray(j?.families) ? j.families : Array.isArray(j?.stage1) ? j.stage1.map((x: any) => x?.family) : [];
      if (!j || String(j.verdict ?? (Array.isArray(j.stage1) && j.stage1.every((x: any) => String(x?.verdict).toUpperCase() === "PASS") ? "PASS" : "")).toUpperCase() !== "PASS" || new Set(fams.filter(Boolean)).size < 2) out.push(F("R7.4", "reply-jury-missing", "replies need a PASS jury from at least two distinct families"));
      if (!input.approval || typeof input.approval !== "object") out.push(F("R7.4", "reply-approval-missing", "replies need an approval"));
    }
    if (ctx.phase === "post" && Array.isArray(input.unreacted_comments)) {
      const sla = input.react_sla_minutes === undefined ? DEFAULT_REACT_SLA_MINUTES : Number(input.react_sla_minutes);
      if (!Number.isFinite(sla) || sla < 0) out.push(F("R7.4", "sla-invalid", "react_sla_minutes must be a non-negative number"));
      else for (const c of input.unreacted_comments) { const t = ms(c?.received_at); if (t === null) out.push(F("R7.4", "sla-unparseable", `comment ${c?.id ?? "?"} has no valid received_at`)); else if (ctx.now - t > sla * 60_000) out.push(F("R7.4", "react-sla-breached", `comment ${c?.id ?? "?"} has gone ${Math.round((ctx.now - t) / 60_000)} min without a like; limit ${sla}`, String(c?.id))); }
    }
    // R7.5
    const rec = input.recipient && typeof input.recipient === "object" ? input.recipient : {};
    const affs: string[] = Array.isArray(rec.affiliations) ? rec.affiliations.map((x: any) => String(x)) : [];
    const berkeley = affs.some((a) => /berkeley/i.test(a)) && !!rec.affiliation_evidence;
    if (/go bears!/i.test(text) && !berkeley) out.push(F("R7.5", "go-bears-unverified", "'Go Bears!' needs recipient.affiliations including Berkeley with affiliation_evidence"));
    if (berkeley && (kind === "network_comment" || kind === "reply") && !text.trimStart().startsWith("Go Bears!")) out.push(F("R7.5", "go-bears-missing", "a verified Berkeley recipient's comment or reply must start with 'Go Bears!'"));
    if (/fellow googler/i.test(text) && !(/google/i.test(String(rec.employer ?? "")) && rec.employer_evidence)) out.push(F("R7.5", "googler-unverified", "'fellow Googler' needs recipient.employer Google with employer_evidence"));
    // R7.6
    if (kind === "hijack" && String(input.hijack_gate_receipt?.verdict ?? "").toUpperCase() !== "PASS") out.push(F("R7.6", "hijack-receipt-missing", "hijack needs hijack_gate_receipt {verdict:'PASS', ref}"));
    else if (kind === "hijack" && !input.hijack_gate_receipt?.ref) out.push(F("R7.6", "hijack-receipt-missing", "hijack_gate_receipt.ref is required"));
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
