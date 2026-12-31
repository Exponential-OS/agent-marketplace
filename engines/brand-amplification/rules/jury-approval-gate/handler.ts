#!/usr/bin/env bun
/**
 * jury-approval-gate — playbook R2.2, R4.4, R4.5, R4.6, R4.7, R5.8.
 * Input: { action:{surface,text,public,delivery?}, jury, fixes?, original_text?, fixed_text?, approval?, asked_owner_at?, staging? }
 * sha256-tied jury pattern follows rules/linkedin-scheduled-first-comment-48h.
 */
import { defineGate, F, sha256, urlsIn, type Finding } from "../../lib/gate-kit";

/** Router tier order from R4.5: free, then paid, then local. */
export const ROUTER_ORDER = ["free", "paid", "local"];
/** Interpretation of R5.8 "draft review requests": any action not marked public:true is a draft awaiting review, so it needs staging. */
export const DRAFT_WHEN_NOT_PUBLIC = true;

const ms = (s: any) => { const t = Date.parse(String(s ?? "")); return Number.isNaN(t) ? null : t; };
const isPass = (v: any) => String(v ?? "").toUpperCase() === "PASS";
/** Multiset signature of numbers, URLs, @mentions and double-quoted strings (R4.4 deterministic backstop). */
export function factSignature(t: string): string[] {
  const s = String(t ?? "");
  const urls = urlsIn(s);
  const noUrl = urls.reduce((a, u) => a.split(u).join(" "), s);
  const nums = (noUrl.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((x) => "n:" + x);
  const men = (noUrl.match(/@[\w.]+/g) ?? []).map((x) => "m:" + x.toLowerCase());
  const quotes = (noUrl.match(/"[^"]*"|\u201c[^\u201d]*\u201d/g) ?? []).map((x) => "q:" + x);
  return [...nums, ...urls.map((u) => "u:" + u), ...men, ...quotes].sort();
}
const approvedByAnand = (a: any) => a && typeof a === "object" && String(a.by).toLowerCase() === "anand";

export const gate = defineGate({
  slug: "jury-approval-gate",
  rules: ["R2.2", "R4.4", "R4.5", "R4.6", "R4.7", "R5.8"],
  remediation: "Run the two-family jury on the exact text (sha256 recorded), fix only meaning-preserving wording, then ask Anand; stage drafts on the platform with media attached; Substack Notes also need Anand's approval of the exact text.",
  run(input) {
    const out: Finding[] = [];
    const a = input.action;
    if (!a || typeof a !== "object") return [F("R4.7", "action-missing", "action {surface,text,public} is required (fail closed)")];
    const text = String(a.text ?? "");
    if (!text) out.push(F("R4.7", "action-text-missing", "action.text is required so the jury hash can be tied to the exact text"));
    const surface = String(a.surface ?? "");
    const isPublic = a.public === true;
    const j = input.jury;

    // R4.7 public action needs a PASS jury over the exact text
    if (isPublic) {
      if (!j || typeof j !== "object") out.push(F("R4.7", "jury-missing", "public action has no jury receipt"));
      else if (j.text_sha256 !== sha256(text)) out.push(F("R4.7", "jury-text-mismatch", "jury.text_sha256 does not equal sha256(action.text); re-run the jury on the exact text"));
    }
    // R4.5 jury shape, validated whenever a jury is required or supplied
    if (j !== undefined && j !== null && typeof j === "object") {
      const s1 = Array.isArray(j.stage1) ? j.stage1 : [];
      if (s1.length < 2) out.push(F("R4.5", "jury-fewer-than-two-lanes", `stage1 has ${s1.length} judge(s); exactly two are required`));
      else if (s1.length > 2) out.push(F("R4.5", "jury-not-exactly-two", `stage1 has ${s1.length} judges; exactly two raw judges are required`));
      const fams = s1.map((x: any) => String(x?.family ?? "").toLowerCase());
      if (s1.length >= 2 && (fams.some((f: string) => !f) || new Set(fams).size < 2)) out.push(F("R4.5", "jury-same-family", "the two stage-1 judges must come from two distinct model families"));
      if (s1.some((x: any) => !isPass(x?.verdict))) out.push(F("R4.5", "jury-not-pass", "a stage-1 judge did not PASS; a tiebreaker never rescues a split"));
      // router order free -> paid -> local
      const tiers = s1.map((x: any) => String(x?.router_tier ?? "").toLowerCase());
      if (tiers.some((t: string) => !ROUTER_ORDER.includes(t))) out.push(F("R4.5", "router-tier-unknown", `each stage-1 router_tier must be one of ${ROUTER_ORDER.join(", ")}`));
      else {
        const top = Math.max(-1, ...tiers.map((t: string) => ROUTER_ORDER.indexOf(t)));
        const tried: any[] = Array.isArray(j.routers_tried) ? j.routers_tried : [];
        for (let i = 0; i < top; i++) if (!tried.some((r) => String(r?.tier).toLowerCase() === ROUTER_ORDER[i] && r?.ok === false)) out.push(F("R4.5", "router-order-skipped", `tier ${ROUTER_ORDER[top]} used without a recorded failure (ok:false) of tier ${ROUTER_ORDER[i]}`));
      }
    } else if (j !== undefined && j !== null) out.push(F("R4.5", "jury-malformed", "jury must be an object"));

    // R4.4 fixes
    const approval = input.approval;
    for (const [i, f] of (Array.isArray(input.fixes) ? input.fixes : []).entries()) {
      if (f?.meaning_preserving !== true && !approvedByAnand(f?.approval) && !approvedByAnand(approval)) out.push(F("R4.4", "fix-changes-meaning", `fix #${i + 1} is not meaning-preserving and has no approval by anand`));
    }
    const hasO = input.original_text !== undefined, hasF = input.fixed_text !== undefined;
    if (hasO !== hasF) out.push(F("R4.4", "fix-text-incomplete", "original_text and fixed_text must be supplied together"));
    else if (hasO && hasF && !approvedByAnand(approval) && JSON.stringify(factSignature(input.original_text)) !== JSON.stringify(factSignature(input.fixed_text))) out.push(F("R4.4", "fix-facts-changed", "numbers, URLs, @mentions or quoted strings differ between original_text and fixed_text and no approval by anand is present"));

    // R4.6 jury first, then ask
    if (input.approval !== undefined || input.asked_owner_at !== undefined) {
      const jt = ms(j?.at);
      if (jt === null) out.push(F("R4.6", "jury-at-unparseable", "jury.at is missing or unparseable, so the jury-then-ask order cannot be proven"));
      else {
        if (input.asked_owner_at !== undefined) { const t = ms(input.asked_owner_at); if (t === null) out.push(F("R4.6", "asked-owner-at-unparseable", "asked_owner_at is not a valid timestamp")); else if (t < jt) out.push(F("R4.6", "asked-before-jury", "Anand was asked before the jury ran; jury first, then ask")); }
        if (input.approval !== undefined) { const t = ms(input.approval?.at); if (t === null) out.push(F("R4.6", "approval-at-unparseable", "approval.at is missing or not a valid timestamp")); else if (t <= jt) out.push(F("R4.6", "approval-before-jury", "approval.at must be later than jury.at")); }
      }
    }

    // R2.2 Substack Notes need owner approval of the exact text
    if (surface === "substack_notes") {
      if (!approvedByAnand(approval) || approval.text_sha256 !== sha256(text)) out.push(F("R2.2", "notes-approval-missing", "Substack Notes need approval {by:'anand', text_sha256 == sha256(action.text)}"));
    }

    // R5.8 staging
    const st = input.staging;
    const needsStaging = a.delivery === "chat_text" || st !== undefined || (DRAFT_WHEN_NOT_PUBLIC && !isPublic);
    if (a.delivery === "chat_text") out.push(F("R5.8", "chat-text-delivery", "drafts must be staged on the platform, never pasted into chat"));
    if (needsStaging) {
      if (!st || typeof st !== "object") out.push(F("R5.8", "staging-missing", "draft review requests need staging {platform, ref, media_attached, formatting_intact}"));
      else {
        if (!st.platform || !st.ref) out.push(F("R5.8", "staging-incomplete", "staging.platform and staging.ref are required"));
        if (st.media_attached !== true) out.push(F("R5.8", "staging-media-missing", "staging.media_attached must be true"));
        if (st.formatting_intact !== true) out.push(F("R5.8", "staging-formatting", "staging.formatting_intact must be true"));
        if ((String(st.platform).toLowerCase() === "x" || surface === "x") && st.approval_card !== true) out.push(F("R5.8", "x-approval-card-missing", "X drafts need staging.approval_card true"));
      }
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
