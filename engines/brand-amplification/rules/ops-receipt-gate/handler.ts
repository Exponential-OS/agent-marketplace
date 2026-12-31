#!/usr/bin/env bun
/**
 * ops-receipt-gate — playbook R14.1, R14.2, R14.3, R14.4.
 *   R14.1 Never re-ask an answered question; one decision at a time.
 *   R14.2 Action receipts (phase post) carry every field; a non-first route needs fallback_reason.
 *   R14.3 Routes follow composio -> linkedin-community-mcp -> ligosocial -> direct-ligosocial -> browser; a later route needs
 *         a recorded failure of every earlier one.
 *   R14.4 A browser route needs browser_reason; with hubs available it also needs a recorded hub failure.
 *
 * Input: { question_key?, approvals_ledger?: [{question_key, approved?, reaction?}], decisions?: [...],
 *          receipt?: {action, surface, target_url, ts, verified, brain_log_ref, route, fallback_reason?},
 *          routes_tried?: [{route, ok}], route?, browser_reason?, hubs_available? }
 * Interpretation: R14.1 runs in phase pre (needs question_key + approvals_ledger, an empty ledger is valid);
 * R14.2 runs in phase post; R14.3/R14.4 run whenever a route is named or routes_tried is supplied, and in phase post always.
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

export const ROUTING_ORDER = ["composio", "linkedin-community-mcp", "ligosocial", "direct-ligosocial", "browser"];
const RECEIPT_FIELDS = ["action", "surface", "target_url", "ts", "verified", "brain_log_ref", "route"];
const present = (v: any) => v !== undefined && v !== null && v !== "" && v !== false;

export const gate = defineGate({
  slug: "ops-receipt-gate",
  rules: ["R14.1", "R14.2", "R14.3", "R14.4"],
  remediation: "Check the approvals ledger before asking and ask one decision at a time; log a complete action receipt; try routes in order (composio, linkedin-community-mcp, ligosocial, direct-ligosocial, browser) and record each failure; use the browser only for a step the hubs cannot do, naming that step.",
  run(input, ctx) {
    const out: Finding[] = [];
    if (ctx.phase === "pre") {
      if (!input.question_key) out.push(F("R14.1", "question-key-missing", "question_key is required (fail closed)"));
      if (!Array.isArray(input.approvals_ledger)) out.push(F("R14.1", "ledger-missing", "approvals_ledger must be an array (it may be empty) (fail closed)"));
      else if (input.question_key && input.approvals_ledger.some((e: any) => e?.question_key === input.question_key)) out.push(F("R14.1", "already-asked", `"${input.question_key}" is already in the approvals ledger; never re-ask`));
      if (input.decisions !== undefined && (!Array.isArray(input.decisions) || input.decisions.length > 1)) out.push(F("R14.1", "multiple-decisions", "ask one decision at a time"));
    }
    const r = input.receipt;
    if (ctx.phase === "post") {
      if (!r || typeof r !== "object") out.push(F("R14.2", "receipt-missing", "phase post requires an action receipt"));
      else {
        for (const f of RECEIPT_FIELDS) if (!present(r[f])) out.push(F("R14.2", "receipt-field-missing", `receipt.${f} is required`, f));
        if (r.route && r.route !== ROUTING_ORDER[0] && !present(r.fallback_reason)) out.push(F("R14.2", "fallback-reason-missing", `route "${r.route}" is not the first route; fallback_reason is required`));
      }
    }
    const tried: any[] | undefined = input.routes_tried;
    const used: string = String(input.route ?? r?.route ?? (Array.isArray(tried) && tried.length ? tried[tried.length - 1]?.route : "") ?? "");
    if (used || tried || ctx.phase === "post") {
      if (!used) out.push(F("R14.3", "route-missing", "route used is required (fail closed)"));
      else if (!ROUTING_ORDER.includes(used)) out.push(F("R14.3", "route-unknown", `route "${used}" is not in the routing order`));
      else {
        const idx = ROUTING_ORDER.indexOf(used);
        const earlier = ROUTING_ORDER.slice(0, idx);
        if (earlier.length && !Array.isArray(tried)) out.push(F("R14.3", "routes-tried-missing", "routes_tried is required to use a later route (fail closed)"));
        else for (const e of earlier) if (!(tried ?? []).some((t: any) => t?.route === e && t?.ok === false)) out.push(F("R14.3", "earlier-route-not-failed", `"${used}" used without a recorded failure of "${e}"`, e));
        if (used === "browser") {
          if (!present(input.browser_reason)) out.push(F("R14.4", "browser-reason-missing", "a browser route needs browser_reason naming the step the hubs cannot do"));
          if (typeof input.hubs_available !== "boolean") out.push(F("R14.4", "hubs-available-missing", "hubs_available (boolean) is required when using the browser (fail closed)"));
          else if (input.hubs_available && !(tried ?? []).some((t: any) => t?.route !== "browser" && t?.ok === false)) out.push(F("R14.4", "browser-without-hub-failure", "hubs are available and no hub failure is recorded; use a hub"));
        }
      }
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
