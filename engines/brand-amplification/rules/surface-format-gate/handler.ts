#!/usr/bin/env bun
/**
 * surface-format-gate — playbook R3.2, R4.3, R5.1, R11.1, R11.2, R11.3.
 * Input: { surface: "linkedin"|"x"|"substack"|"x_daily_plan", text?, reply_text?, row?, x_premium?, plan? }
 */
import { defineGate, F, urlsIn, type Finding } from "../../lib/gate-kit";

const SUBSTACK_ROWS = ["Artificial Intelligence", "Blockchain", "Signal", "Under The Hood"];
const SUBSTACK_SURFACES = new Set(["substack", "substack_longform"]); // interpretation: names for a Substack long-form item
const X_LIMIT_PREMIUM = 25000;
const X_LIMIT_STANDARD = 280;
// Interpretation of "no run of more than 4 consecutive non-blank lines".
const MAX_RUN_NONBLANK = 4;
// Playbook: blank-line share of all lines <= 35%.
const MAX_BLANK_SHARE = 0.35;
// Interpretation of "short ALL-CAPS section title": <= 6 words.
const MAX_TITLE_WORDS = 6;
const KEYCAP_RE = /[0-9]\uFE0F?\u20E3/;

function linkedinFormat(text: string, out: Finding[]) {
  const lines = text.replace(/\s+$/, "").split("\n");
  if (/\*\*|__|`/.test(text) || lines.some((l) => /^\s*#/.test(l) || /^\s*[-*]\s/.test(l))) out.push(F("R5.1", "markdown-present", "LinkedIn post must be plain text: no **, __, leading #, backticks, or '- '/'* ' bullets"));
  if (lines.some((l) => /^\s*\d+[.)]\s/.test(l))) out.push(F("R5.1", "plain-numbered-list", "numbered lists must use keycap emoji (1️⃣ 2️⃣ ...), not '1.' or '1)'"));
  let run = 0, maxRun = 0;
  for (const l of lines) { run = l.trim() ? run + 1 : 0; maxRun = Math.max(maxRun, run); }
  if (maxRun > MAX_RUN_NONBLANK) out.push(F("R5.1", "no-blank-line-breaks", `${maxRun} consecutive non-blank lines; max ${MAX_RUN_NONBLANK}`));
  const blanks = lines.filter((l) => !l.trim()).length;
  if (lines.length && blanks / lines.length > MAX_BLANK_SHARE) out.push(F("R5.1", "too-many-blank-lines", `blank lines are ${(100 * blanks / lines.length).toFixed(0)}% of all lines; max ${MAX_BLANK_SHARE * 100}%`));
  const hasTitle = lines.some((l) => { const t = l.replace(KEYCAP_RE, "").trim(); return /[A-Z]/.test(t) && t === t.toUpperCase() && !/[a-z]/.test(t) && t.split(/\s+/).length <= MAX_TITLE_WORDS; });
  if (!hasTitle) out.push(F("R5.1", "no-caps-title", `needs at least one short ALL-CAPS section title line (<= ${MAX_TITLE_WORDS} words)`));
}

export const gate = defineGate({
  slug: "surface-format-gate",
  rules: ["R3.2", "R4.3", "R5.1", "R11.1", "R11.2", "R11.3"],
  remediation: "LinkedIn/X post bodies carry no URL (link goes in the first comment / reply_text); Substack long-form needs a row; LinkedIn posts are plain text with keycap numbering, blank-line breaks and an ALL-CAPS title; X respects its length cap and the day opens with a reply.",
  run(input) {
    const out: Finding[] = [];
    const surface = String(input.surface ?? "");
    const text = typeof input.text === "string" ? input.text : "";
    if (!["linkedin", "x", "substack", "substack_longform", "x_daily_plan"].includes(surface)) { out.push(F("R5.1", "surface-unknown", `surface "${surface}" is missing or not one of linkedin, x, substack, x_daily_plan`)); return out; }
    const needsText = surface === "linkedin" || surface === "x";
    if (needsText && !text.trim()) out.push(F(surface === "x" ? "R11.1" : "R3.2", "text-missing", "text is required (fail closed)"));
    if (surface === "linkedin" && text.trim()) {
      if (urlsIn(text).length) out.push(F("R3.2", "url-in-post-body", "LinkedIn post body contains a URL; external links go in comments only"));
      linkedinFormat(text, out);
    }
    if (SUBSTACK_SURFACES.has(surface) && !SUBSTACK_ROWS.includes(String(input.row ?? ""))) out.push(F("R4.3", "row-missing-or-unknown", `Substack long-form needs row in ${SUBSTACK_ROWS.join(" | ")}`));
    if (surface === "x" && text.trim()) {
      const premium = input.x_premium === undefined ? true : input.x_premium === true; // default true for @thewhyman
      const limit = premium ? X_LIMIT_PREMIUM : X_LIMIT_STANDARD;
      if (text.length > limit) out.push(F("R11.1", "x-too-long", `${text.length} chars exceeds ${limit}`));
      if (urlsIn(text).length) out.push(F("R11.3", "url-in-x-body", "X main post body must not contain a URL; put the link in reply_text"));
    }
    if (surface === "x_daily_plan" || input.plan !== undefined) {
      const actions = input.plan?.actions;
      if (!Array.isArray(actions) || actions.length === 0) out.push(F("R11.2", "plan-missing", "X daily plan with actions[] is required (fail closed)"));
      else {
        const parsed = actions.map((a: any) => ({ type: a?.type, t: Date.parse(a?.at) }));
        if (parsed.some((a) => !["reply", "post"].includes(a.type) || Number.isNaN(a.t))) out.push(F("R11.2", "plan-invalid", "every action needs type reply|post and a parseable at"));
        else {
          const replies = parsed.filter((a) => a.type === "reply").map((a) => a.t);
          const posts = parsed.filter((a) => a.type === "post").map((a) => a.t);
          if (posts.length && (!replies.length || Math.min(...replies) > Math.min(...posts))) out.push(F("R11.2", "reply-not-first", "at least one reply must be at or before the first post of the day"));
          if (!posts.length && !replies.length) out.push(F("R11.2", "plan-missing", "plan has no actions"));
        }
      }
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
