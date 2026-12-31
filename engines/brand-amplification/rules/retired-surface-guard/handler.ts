#!/usr/bin/env bun
/**
 * retired-surface-guard — playbook R7.7.
 * Input: { action, source_path?, actor, modified_paths?, charter? }  (charter: string or {name,status})
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

const RETIRED_FILES = ["linkedin-comments.json", "linkedin-posts.json"];
const OWNER = "ligosocialbot";
const ACTIONS = ["post", "comment", "reply", "connect", "read"];
const WRITE_ACTIONS = new Set(["post", "comment", "reply", "connect"]);
const base = (p: string) => String(p ?? "").split(/[\\/]/).pop()!.toLowerCase();
/** Interpretation: a charter naming LINKEDIN-COMMENTS-POSTER is active unless its status (or text) says archived/retired. */
const INACTIVE = /archiv|retir/i;

export const gate = defineGate({
  slug: "retired-surface-guard",
  rules: ["R7.7"],
  remediation: "linkedin-comments.json and linkedin-posts.json are the retired poster surface; only ligosocialbot may touch them. Hand the work to ligosocialbot and do not read them as a live queue.",
  run(input) {
    const out: Finding[] = [];
    const actor = String(input.actor ?? "").toLowerCase();
    if (!actor) out.push(F("R7.7", "actor-missing", "actor is required to decide who may touch the retired surface"));
    const action = String(input.action ?? "").toLowerCase();
    if (!ACTIONS.includes(action)) out.push(F("R7.7", "action-unknown", `action must be one of ${ACTIONS.join(", ")}`));
    const notOwner = actor !== OWNER;
    if (WRITE_ACTIONS.has(action) && notOwner) {
      if (!input.source_path) out.push(F("R7.7", "source-path-missing", "post/comment/reply/connect needs source_path so the retired surface can be ruled out (fail closed)"));
      else if (RETIRED_FILES.includes(base(input.source_path))) out.push(F("R7.7", "retired-source", `${action} sourced from ${base(input.source_path)}, which belongs to ${OWNER}`));
    }
    for (const p of Array.isArray(input.modified_paths) ? input.modified_paths : []) if (RETIRED_FILES.includes(base(p)) && notOwner) out.push(F("R7.7", "retired-file-modified", `${base(p)} modified by ${actor || "unknown"}; only ${OWNER} may`, String(p)));
    const c = input.charter;
    if (c !== undefined && c !== null) {
      const name = typeof c === "string" ? c : String(c?.name ?? "");
      const inactive = typeof c === "string" ? INACTIVE.test(c) : INACTIVE.test(String(c?.status ?? ""));
      if (/LINKEDIN-COMMENTS-POSTER/i.test(name) && !inactive) out.push(F("R7.7", "retired-charter-active", "LINKEDIN-COMMENTS-POSTER is retired and may not be named as an active charter"));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
