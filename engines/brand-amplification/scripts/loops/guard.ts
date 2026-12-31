// Runner-side enforcement of playbook R14.10 (no silent success). Every loop run is evaluated by rules/no-silent-success-gate;
// a BLOCK means: the failing steps are named, an ALERT line goes to the brain log, and the process exits non-zero.
// Every run (even a clean one) writes exactly one summary line to the brain log, and that line is READ BACK before the run may exit 0.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { evaluate, RUNNER_CODES } from "../../rules/no-silent-success-gate/handler";
import type { Finding } from "../../lib/gate-kit";

export const ACTOR = "xos-bae-loops";
export const brainLogPath = (workspace: string, env: Record<string, string | undefined> = process.env) => env.BAE_BRAIN_LOG ?? join(workspace, "brand-amplification", "brand-action-log.jsonl");
const readLines = (p: string): Record<string, unknown>[] => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);

type Step = Record<string, unknown>;
export interface FinalizeOpts { runId: string; now?: Date; dryRun: boolean; log?: string }
export interface Finalized { exit_code: number; failed_loops: string[]; summary: Record<string, unknown>; alerts: Record<string, unknown>[]; gate: Record<string, unknown> }

const brief = (steps: Step[]) => steps.filter((s) => s.ok !== true || s.kind === "halt").slice(0, 6).map((s) => `${s.step}: ${String(s.reason ?? s.halted ?? "failed").slice(0, 160)}`);

/** Evaluate every loop's results, write the brain-log summary + ALERT lines, verify they landed, and return the process exit code. */
export function finalizeRun(workspace: string, results: Record<string, Step[]>, o: FinalizeOpts): Finalized {
  const now = o.now ?? new Date(); const ts = now.toISOString(); const log = o.log ?? brainLogPath(workspace);
  mkdirSync(dirname(log), { recursive: true });
  const loops: Record<string, unknown> = {}; const alerts: Record<string, unknown>[] = []; const failed: string[] = []; const gateOut: Record<string, unknown> = {};
  for (const [name, steps] of Object.entries(results)) {
    const r = evaluate({ loop: name, run_id: o.runId, steps }, { now: now.getTime(), phase: "post" });
    gateOut[name] = { verdict: r.verdict, codes: [...new Set(r.findings.map((f: Finding) => f.code))] };
    const landed = steps.reduce((n, s) => n + (typeof s.landed === "number" && !s.landed_counted_in ? (s.landed as number) : 0), 0);
    loops[name] = { steps: steps.length, ok_steps: steps.filter((s) => s.ok === true).length, landed, verdict: r.verdict };
    if (r.verdict === "BLOCK") {
      failed.push(name);
      alerts.push({ ts, actor: ACTOR, route: "background-loop", platform: "all", action: "ALERT", severity: "alert", rule: "R14.10", loop: name, run_id: o.runId, dry_run: o.dryRun, surface_to: "brand-management-bot-morning-brief",
        summary: `ALERT ${name}: ${r.findings.length} violation(s) (${[...new Set(r.findings.map((f) => f.code))].join(", ")}). ${brief(steps).join(" || ")}`.slice(0, 1200), findings: r.findings.slice(0, 20).map((f) => ({ code: f.code, step: f.subject ?? null, detail: f.detail.slice(0, 200) })) });
    }
  }
  const summary = { ts, actor: ACTOR, route: "background-loop", platform: "all", action: "loop-run-summary", run_id: o.runId, dry_run: o.dryRun, ok: failed.length === 0,
    summary: `${Object.keys(results).length} loop(s): ${Object.entries(loops).map(([n, v]: [string, any]) => `${n} ${v.verdict === "PASS" ? "ok" : "FAILED"} (${v.ok_steps}/${v.steps} steps ok, ${v.landed} landed)`).join("; ")}${failed.length ? `; ${alerts.length} ALERT line(s) written` : ""}`, loops };
  appendFileSync(log, [summary, ...alerts].map((x) => JSON.stringify(x)).join("\n") + "\n");
  // Verify the writes landed (re-read), then self-check the run against the gate with the runner's own evidence.
  const back = readLines(log).filter((l) => l.run_id === o.runId);
  const summaryLogged = back.some((l) => l.action === "loop-run-summary"); const alertsLogged = back.filter((l) => l.action === "ALERT").length >= alerts.length;
  let exit_code = failed.length ? 1 : 0;
  for (const [name, steps] of Object.entries(results)) {
    const chk = evaluate({ loop: name, run_id: o.runId, steps, exit_code, alert_logged: alertsLogged && (!failed.includes(name) || back.some((l) => l.action === "ALERT" && l.loop === name)), summary_logged: summaryLogged }, { now: now.getTime(), phase: "post" });
    if (chk.findings.some((f) => RUNNER_CODES.includes(f.code))) { exit_code = 1; if (!failed.includes(name)) failed.push(name); console.error(`R14.10 runner self-check failed for ${name}: ${chk.findings.filter((f) => RUNNER_CODES.includes(f.code)).map((f) => f.code).join(", ")}`); }
  }
  return { exit_code, failed_loops: failed, summary, alerts, gate: gateOut };
}
