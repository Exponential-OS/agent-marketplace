#!/usr/bin/env bun
/**
 * action-scope-gate — playbook R10.7, R10.8, R14.8.
 *   R10.7 A standing approval ("invite_to_follow") covers only invite_to_follow_click; DMs, connection requests,
 *         posts, comments and personalised outreach need an explicit per-action approval.
 *   R10.8 LinkedIn actions use chrome-devtools-mcp (never playwright) with port 9222 up; phase post needs tab_closed + background_tab.
 *   R14.8 Irreversible actions: resend/republish needs a same-turn resend_authorization; messages to a human outside the swarm
 *         need a per-message approval bound to the exact text, same turn, and the people file read first. Agents pass.
 *
 * Input: { action, standing_approval?, approval?, surface?, tool?, port_9222_up?, tab_closed?, background_tab?,
 *          action_label?, already_published?, resend_authorization?, recipient_type?, text?,
 *          per_message_approval?, people_file_read?, current_turn_id? }
 *
 * Port probe: `evaluate` is synchronous (kit contract), so it can only use `input.port_9222_up`; when that boolean is absent it
 * BLOCKs (port-unverified). The real TCP probe lives in `probePort9222` and is applied by `evaluateWithProbe` (used by the CLI),
 * which fills `port_9222_up` BEFORE evaluating. Tests inject `port_9222_up` or a fake `probe` and never open a socket.
 */
import { connect } from "node:net";
import { defineGate, F, sha256, type Finding, type Receipt } from "../../lib/gate-kit";

/** Actions that always need an explicit per-action approval (spec R10.7 list). */
const NEEDS_APPROVAL = new Set(["dm", "connection_request", "post", "comment", "personalized_outreach"]);
/** Interpretation: the only standing approval the playbook names. Unknown values fail closed. */
const STANDING_APPROVALS = new Set(["invite_to_follow"]);
const STANDING_ACTION = "invite_to_follow_click";
const IRREVERSIBLE_RE = /publish|send to all|republish|resend|notify subscribers|send email/i;
/** Interpretation: recipient_type is mandatory when the action is outreach-class or carries text. */
const RECIPIENT_TYPES = new Set(["agent", "human_outside_swarm"]);
export const PORT_PROBE_HOST = "127.0.0.1";
export const PORT_PROBE_PORT = 9222;
/** Playbook: short probe. 500 ms per spec. */
export const PORT_PROBE_TIMEOUT_MS = 500;

/** Real TCP connect probe. Exported so tests/callers can replace or bypass it. Never called by `evaluate`. */
export function probePort9222(host = PORT_PROBE_HOST, port = PORT_PROBE_PORT, timeoutMs = PORT_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

const hasApproval = (a: any) => !!a && typeof a === "object" && Object.keys(a).length > 0;

export const gate = defineGate({
  slug: "action-scope-gate",
  rules: ["R10.7", "R10.8", "R14.8"],
  remediation: "Do only the action the standing approval names, get an explicit approval for DMs/connects/posts/comments; use chrome-devtools-mcp with port 9222 up (ask the owner to run the launcher), close the tab and keep it in the background after; never resend/republish without a same-turn resend authorization; message outside humans only with a per-message approval for the exact text after reading their people file.",
  run(input, ctx) {
    const out: Finding[] = [];
    const action = String(input.action ?? "");
    if (!action) out.push(F("R10.7", "action-missing", "action is required (fail closed)"));
    // R10.7
    if (input.standing_approval !== undefined) {
      if (!STANDING_APPROVALS.has(String(input.standing_approval))) out.push(F("R10.7", "standing-approval-unknown", `standing_approval "${input.standing_approval}" is not a known approval`));
      else if (action && action !== STANDING_ACTION && !hasApproval(input.approval)) out.push(F("R10.7", "outside-standing-scope", `"${action}" is outside the invite_to_follow standing approval; it needs an explicit per-action approval`));
    }
    if (action && NEEDS_APPROVAL.has(action) && !hasApproval(input.approval)) out.push(F("R10.7", "approval-missing", `"${action}" needs an explicit per-action approval`));
    // R10.8
    if (!input.surface) out.push(F("R10.8", "surface-missing", "surface is required to know whether the LinkedIn tooling rule applies (fail closed)"));
    if (input.surface === "linkedin") {
      if (input.tool !== "chrome-devtools-mcp") out.push(F("R10.8", "wrong-tool", `LinkedIn requires chrome-devtools-mcp (never playwright); got "${input.tool ?? ""}"`));
      if (typeof input.port_9222_up !== "boolean") out.push(F("R10.8", "port-unverified", "port_9222_up not supplied and no probe result available (fail closed); run evaluateWithProbe"));
      else if (!input.port_9222_up) out.push(F("R10.8", "port-9222-down", "port 9222 is down; ask the owner to run the launcher"));
      if (ctx.phase === "post") {
        if (input.tab_closed !== true) out.push(F("R10.8", "tab-not-closed", "phase post requires tab_closed:true"));
        if (input.background_tab !== true) out.push(F("R10.8", "not-background-tab", "phase post requires background_tab:true"));
      }
    }
    // R14.8
    const label = String(input.action_label ?? action);
    if (IRREVERSIBLE_RE.test(label) && input.already_published === true) {
      const ra = input.resend_authorization;
      if (!ra || ra.by !== "anand" || !input.current_turn_id || ra.turn_id !== input.current_turn_id || ra.action !== label) out.push(F("R14.8", "resend-unauthorized", `"${label}" on an already-published item needs resend_authorization by anand, this turn, naming the action`));
    }
    const rt = input.recipient_type;
    if (rt !== undefined && !RECIPIENT_TYPES.has(String(rt))) out.push(F("R14.8", "recipient-type-unknown", `recipient_type "${rt}" is not agent or human_outside_swarm`));
    else if (rt === undefined && (NEEDS_APPROVAL.has(action) || input.text !== undefined)) out.push(F("R14.8", "recipient-type-missing", "recipient_type is required for outreach-class actions or actions with text (fail closed)"));
    if (rt === "human_outside_swarm") {
      const p = input.per_message_approval;
      if (typeof input.text !== "string" || !input.text) out.push(F("R14.8", "text-missing", "text is required to verify the per-message approval"));
      else if (!p || p.text_sha256 !== sha256(input.text) || !input.current_turn_id || p.turn_id !== input.current_turn_id) out.push(F("R14.8", "per-message-approval-missing", "a message to a human outside the swarm needs a per_message_approval for this exact text in this turn"));
      if (input.people_file_read !== true) out.push(F("R14.8", "people-file-unread", "read the recipient's people file first (people_file_read:true)"));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
/** Fills port_9222_up from `probe` (default: the real TCP probe) when the caller did not supply it, then evaluates. */
export async function evaluateWithProbe(input: any, probe: () => Promise<boolean> = () => probePort9222()): Promise<Receipt> {
  if (input && typeof input === "object" && input.surface === "linkedin" && typeof input.port_9222_up !== "boolean") {
    let up = false;
    try { up = await probe(); } catch { up = false; }
    input = { ...input, port_9222_up: up };
  }
  return evaluate(input);
}
if (import.meta.main) {
  let input: any = null;
  try { input = JSON.parse(process.argv.slice(2).join(" ").trim()); } catch { /* fail closed in evaluate */ }
  const r = await evaluateWithProbe(input ?? {});
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.verdict === "BLOCK" ? 1 : 0);
}
