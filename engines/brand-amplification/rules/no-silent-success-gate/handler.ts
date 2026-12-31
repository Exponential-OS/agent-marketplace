#!/usr/bin/env bun
/**
 * no-silent-success-gate — playbook R14.10 (Anand, 2026-12-29): no silent success.
 * A loop step that ran but produced no real result (0 items landed, empty stats, no receipt) must not report ok:true.
 * Empty or unverified results are a loud failure: the step is failed, the run exits non-zero, and an ALERT line is
 * written to the brain log.
 *
 * Input (one loop run): {
 *   loop, run_id,
 *   steps: [{ step, ok, kind: "collect"|"discover"|"action"|"learn"|"skipped"|"halt",
 *             landed?, receipt_ok?, attempted?, confirmed?, skipped? }],
 *   halted?: string,
 *   exit_code?, alert_logged?, summary_logged?   // run-level evidence, checked once present (post-run self-check)
 * }
 * Verdict BLOCK = the run must be treated as failed (exit non-zero + ALERT). PASS = every step landed real, verified data.
 * Interpretation: an empty `steps` list is invalid; a loop that is simply not due reports one `skipped:not_due` step (a run skipped because another run holds the lock is ok:false); a run that was due
 * but did nothing is itself a silent success. The verdict is fail closed on every missing field.
 */
import { defineGate, F, type Finding } from "../../lib/gate-kit";

const KINDS = ["collect", "discover", "action", "learn", "skipped", "halt"];
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Codes that mean the RUNNER ignored a failure (as opposed to the step itself failing). */
export const RUNNER_CODES = ["failure-exit-zero", "exit-code-missing", "alert-missing", "summary-missing"];

export const gate = defineGate({
  slug: "no-silent-success-gate",
  rules: ["R14.10"],
  remediation: "Mark the step failed (ok:false), exit non-zero, and write an ALERT line to brand-amplification/brand-action-log.jsonl. An empty or unverified result is never ok:true. Fix the connector, not the check.",
  run(input) {
    const out: Finding[] = [];
    const steps = input.steps;
    if (!Array.isArray(steps)) return [F("R14.10", "steps-missing", "steps must be an array (fail closed)")];
    if (steps.length === 0) return [F("R14.10", "no-steps-no-reason", "the run reported no steps and no skipped reason: a due loop that did nothing is a silent success")];
    for (const s of steps) {
      const id = String(s?.step ?? "?");
      if (!s || typeof s !== "object" || !s.step) { out.push(F("R14.10", "step-malformed", "step needs an id", id)); continue; }
      if (!KINDS.includes(s.kind)) { out.push(F("R14.10", "step-kind-missing", `step.kind must be one of ${KINDS.join(", ")} (fail closed)`, id)); continue; }
      if (s.kind === "halt") { out.push(F("R14.10", "loop-halted", `loop halted: ${s.halted ?? "unknown"}`, id)); continue; }
      if (s.ok !== true) { out.push(F("R14.10", "step-failed", `step reported ok:${s.ok}${s.reason ? ` (${s.reason})` : ""}`, id)); continue; }
      if (s.kind === "skipped") { if (s.skipped !== "not_due") out.push(F("R14.10", "skip-reason-missing", "an ok skipped step must be not_due (a lock-skipped run did nothing and is a failure)", id)); continue; }
      if (s.kind === "collect" || s.kind === "discover") {
        if (!num(s.landed) || s.landed <= 0) out.push(F("R14.10", "empty-result-reported-ok", `ok:true with landed=${s.landed}: zero items is a failure, not a success`, id));
        if (s.receipt_ok !== true) out.push(F("R14.10", "receipt-missing", "ok:true needs receipt_ok:true (the result was re-read and confirmed)", id));
      } else if (s.kind === "action") {
        if (!num(s.attempted) || !num(s.confirmed)) out.push(F("R14.10", "receipt-missing", "an action step needs numeric attempted and confirmed counts (fail closed)", id));
        else if (s.confirmed !== s.attempted) out.push(F("R14.10", "unconfirmed-action", `attempted ${s.attempted} but only ${s.confirmed} have a receipt`, id));
      } else if (s.kind === "learn") {
        if (s.receipt_ok !== true) out.push(F("R14.10", "receipt-missing", "a learn/write-back step needs receipt_ok:true", id));
      }
    }
    if (typeof input.halted === "string" && input.halted) out.push(F("R14.10", "loop-halted", `loop halted: ${input.halted}`));
    // Run-level evidence: only checked when the runner supplies it (the post-run self-check).
    if ("exit_code" in input || "alert_logged" in input || "summary_logged" in input) {
      const bad = out.length > 0;
      if (!num(input.exit_code)) out.push(F("R14.10", "exit-code-missing", "exit_code must be a number (fail closed)"));
      else if (bad && input.exit_code === 0) out.push(F("R14.10", "failure-exit-zero", "the run has failed or empty steps but exits 0"));
      if (bad && input.alert_logged !== true) out.push(F("R14.10", "alert-missing", "a failed or empty run must write an ALERT line to the brain log"));
      if (input.summary_logged !== true) out.push(F("R14.10", "summary-missing", "every run writes one summary line to the brain log"));
    }
    return out;
  },
});
export const evaluate = gate.evaluate;
if (import.meta.main) gate.main();
