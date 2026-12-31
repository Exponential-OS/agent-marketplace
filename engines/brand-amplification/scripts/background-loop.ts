// BAE background loops: THREE separate loops, all auto-started when the background-loop skill loads (SessionStart).
//   1. metrics-learning   collect + enhance post metrics, learn what works / not, write back to the brain
//   2. comments           like/support comments, reply to every comment under jury + owner approval
//   3. company-invites    spend free monthly LinkedIn invite credits on EVERY administered company page
// Each loop has its own steps, cadence, lock, state, receipts, failure metrics and output dir
// (brand-amplification/loop/<name>/). Autostart returns in milliseconds and detaches one process per due loop.
// LIVE side effects are off unless BAE_LOOP_LIVE=1 (loops 2 and 3 default to dry-run).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { loopPaths } from "./loops/core";
import * as metrics from "./loops/metrics-learning";
import * as comments from "./loops/comments";
import * as invites from "./loops/company-invites";
import { makeDrafter } from "./loops/drafter";
import { finalizeRun } from "./loops/guard";
import { isLive, skippedStep } from "./loops/core";

export const LOOPS = [
  { name: metrics.NAME, due: (w: string, now: Date, sd?: string) => metrics.anyDue(loopPaths(w, metrics.NAME, sd), now), run: (w: string, sd?: string) => metrics.run(w, {}, sd) },
  { name: comments.NAME, due: (w: string, now: Date, sd?: string) => comments.anyDue(loopPaths(w, comments.NAME, sd), now), run: (w: string, sd?: string) => comments.run(w, process.env.BAE_LOOP_NO_DRAFT === "1" ? {} : { drafter: makeDrafter() }, sd) },
  { name: invites.NAME, due: (w: string, now: Date, sd?: string) => invites.due(loopPaths(w, invites.NAME, sd), now), run: (w: string, sd?: string) => invites.run(w, {}, sd) },
] as const;

/** Which loops would autostart right now. Pure given the workspace state, so it is testable without spawning. */
export function loopsToStart(workspace: string, now = new Date(), stateDir?: string, env: Record<string, string | undefined> = process.env): string[] {
  if (env.BAE_LOOP_DISABLE === "1") return [];
  if (!existsSync(join(workspace, "brand-amplification"))) return []; // not a BAE workspace
  const off = new Set((env.BAE_LOOP_DISABLE_ONLY ?? "").split(",").filter(Boolean));
  return LOOPS.filter((l) => !off.has(l.name) && l.due(workspace, now, stateDir)).map((l) => l.name);
}

if (import.meta.main) {
  const workspace = process.env.BAE_WORKSPACE ?? process.cwd();
  const stateDir = process.env.BAE_LOOP_STATE_DIR;
  const only = process.argv.find((a) => a.startsWith("--loop="))?.slice(7);
  if (process.argv.includes("--autostart")) {
    for (const name of loopsToStart(workspace, new Date(), stateDir)) spawn(process.execPath, [import.meta.path, `--loop=${name}`], { detached: true, stdio: "ignore", env: process.env }).unref();
    process.exit(0); // never blocks session start
  }
  const targets = LOOPS.filter((l) => !only || l.name === only);
  if (only && targets.length === 0) { console.error(`unknown loop '${only}'. FIX: use one of ${LOOPS.map((l) => l.name).join(", ")}`); process.exit(2); }
  // R14.10 (no silent success): every loop run is evaluated by rules/no-silent-success-gate. A loop that was due but produced nothing,
  // landed zero items, lacks a receipt, or halted is a FAILURE: ALERT line in the brain log + non-zero exit. One summary line per run.
  const now = new Date();
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const l of targets) {
    const wasDue = l.due(workspace, now, stateDir);
    const r = (await l.run(workspace, stateDir)) as Record<string, unknown>[];
    out[l.name] = r.length === 0 && !wasDue ? [skippedStep("not_due")] : r; // an empty result from a DUE loop stays empty so the gate flags it
  }
  const runId = `bae-loops-${now.toISOString().replace(/[:.]/g, "")}`;
  const fin = finalizeRun(workspace, out, { runId, now, dryRun: !isLive() });
  console.log(JSON.stringify({ run_id: runId, exit_code: fin.exit_code, failed_loops: fin.failed_loops, gate: fin.gate, loops: out }));
  process.exit(fin.exit_code);
}
