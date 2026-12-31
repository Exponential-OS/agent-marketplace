#!/usr/bin/env bun
/** CLI: bun run scripts/check-playbook-coverage.ts [--playbook PATH] [--repo DIR]. Exit 1 on any gap. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkCoverage } from "../lib/playbook-coverage";

export function resolvePlaybook(arg?: string): string | null {
  const rel = join("brand-amplification", "PLAYBOOK.md");
  const cands = [arg, process.env.BAE_PLAYBOOK, process.env.CAREER_HOME && join(process.env.CAREER_HOME, rel), process.env.BAE_WORKSPACE && join(process.env.BAE_WORKSPACE, rel), join(process.cwd(), rel)];
  return cands.find((p): p is string => !!p && existsSync(p)) ?? null;
}
if (import.meta.main) {
  const a = process.argv.slice(2); const get = (k: string) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const repo = resolve(get("--repo") ?? join(dirname(import.meta.path), ".."));
  const pb = resolvePlaybook(get("--playbook"));
  if (!pb) { console.error("playbook not found (set --playbook or BAE_PLAYBOOK). Failing closed."); process.exit(1); }
  const { errors, rows, rules } = checkCoverage(readFileSync(pb, "utf8"), repo);
  console.log(`playbook ${pb}: ${rules.length} rules, ${rows.length} matrix rows, ${rows.filter((r) => r.status === "PROSE").length} prose-only, ${errors.length} error(s)`);
  for (const e of errors) console.error(`  ${e.code} ${e.id ?? ""}: ${e.detail}`);
  process.exit(errors.length ? 1 : 0);
}
