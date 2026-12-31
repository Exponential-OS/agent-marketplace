#!/usr/bin/env bun
/** Regenerates the "Playbook gates" block in every skill named in the playbook matrix. bun run scripts/sync-playbook-gates.ts [--playbook PATH] [--check] */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BLOCK_BEGIN, BLOCK_END, parseMatrix, skillBlock } from "../lib/playbook-coverage";
import { resolvePlaybook } from "./check-playbook-coverage";

const a = process.argv.slice(2); const repo = resolve(join(dirname(import.meta.path), ".."));
const pb = resolvePlaybook(a.includes("--playbook") ? a[a.indexOf("--playbook") + 1] : undefined);
if (!pb) { console.error("playbook not found"); process.exit(1); }
const rows = parseMatrix(readFileSync(pb, "utf8"));
const skills = [...new Set(rows.flatMap((r) => r.skills))];
let drift = 0;
for (const s of skills) {
  const f = join(repo, "skills", s, "SKILL.md");
  if (!existsSync(f)) { console.error(`missing ${f}`); drift++; continue; }
  const cur = readFileSync(f, "utf8"); const block = skillBlock(s, rows);
  const i = cur.indexOf(BLOCK_BEGIN), j = cur.indexOf(BLOCK_END);
  const next = i >= 0 && j > i ? cur.slice(0, i) + block + cur.slice(j + BLOCK_END.length) : cur.replace(/\n*$/, "\n\n") + block + "\n";
  if (next !== cur) { drift++; if (!a.includes("--check")) writeFileSync(f, next); }
}
console.log(`${skills.length} skills, ${drift} ${a.includes("--check") ? "out of sync" : "updated"}`);
process.exit(a.includes("--check") && drift ? 1 : 0);
