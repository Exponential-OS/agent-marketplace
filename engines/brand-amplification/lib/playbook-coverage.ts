/**
 * lib/playbook-coverage.ts — parses the ONE playbook (brand-amplification/PLAYBOOK.md) and its section 16
 * coverage matrix, and checks them against this plugin repo. Used by scripts/check-playbook-coverage.ts
 * (CI + pre-commit) and scripts/sync-playbook-gates.ts (generates the per-skill blocks).
 *
 * Playbook rule R14.6 / R14.9: a rule with no owning skill or no gate must fail the build.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface MatrixRow { id: string; skills: string[]; gate: string; runs: string; status: "GATE" | "PROSE"; reason: string }
export interface CoverageError { code: string; id?: string; detail: string }

export const MATRIX_BEGIN = "<!-- coverage-matrix:begin -->";
export const MATRIX_END = "<!-- coverage-matrix:end -->";
const ID_RE = /\[(R\d+\.\d+)\]/g;
export const MIN_PROSE_REASON = 25;

export function parseMatrix(playbook: string): MatrixRow[] {
  const a = playbook.indexOf(MATRIX_BEGIN), b = playbook.indexOf(MATRIX_END);
  if (a < 0 || b < a) return [];
  const rows: MatrixRow[] = [];
  for (const line of playbook.slice(a, b).split("\n")) {
    if (!/^\|\s*R\d+\.\d+\s*\|/.test(line)) continue;
    const c = line.split("|").slice(1, -1).map((s) => s.trim());
    if (c.length < 5) continue;
    const prose = /^PROSE\b/i.test(c[4]);
    rows.push({
      id: c[0], skills: c[1].split(",").map((s) => s.trim()).filter(Boolean),
      gate: /^none$/i.test(c[2]) ? "" : c[2], runs: /^none$/i.test(c[3]) ? "" : c[3],
      status: prose ? "PROSE" : "GATE", reason: prose ? c[4].replace(/^PROSE:?\s*/i, "") : "",
    });
  }
  return rows;
}

/** Rule ids and untagged bullets in rule sections (numbered sections except the conflict register and the coverage matrix; unnumbered Appendix sections are reference data). */
export function parseRules(playbook: string) {
  const lines = playbook.split("\n");
  const ids: string[] = [];
  const untagged: { line: number; text: string }[] = [];
  let sec = 0;
  let inRules = false;
  let fm = 0;
  lines.forEach((ln, i) => {
    if (ln.trim() === "---" && fm < 2) { fm++; return; }
    if (fm < 2) return;
    const h = ln.match(/^##\s+(\d+)\.\s*(.*)$/);
    if (h) { sec = +h[1]; inRules = !/^(conflict register|skill and gate coverage)/i.test(h[2].trim()); }
    else if (/^##\s/.test(ln)) inRules = false; // unnumbered "## Appendix ..." is reference data, not rules
    if (sec < 1 || !inRules) return;
    for (const m of ln.matchAll(ID_RE)) ids.push(m[1]);
    if (/^- /.test(ln) && !ID_RE.test(ln)) untagged.push({ line: i + 1, text: ln.slice(0, 80) });
    ID_RE.lastIndex = 0;
  });
  return { ids: [...new Set(ids)], untagged };
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out); else if (/\.test\.ts$/.test(f)) out.push(p);
  }
  return out;
}

export function checkCoverage(playbook: string, repo: string): { errors: CoverageError[]; rows: MatrixRow[]; rules: string[] } {
  const errors: CoverageError[] = [];
  const err = (code: string, detail: string, id?: string) => errors.push({ code, id, detail });
  const { ids, untagged } = parseRules(playbook);
  const rows = parseMatrix(playbook);
  if (!rows.length) err("matrix-missing", "playbook has no coverage matrix between the coverage-matrix markers");
  if (!ids.length) err("no-rules", "no [R<section>.<n>] rule ids found in the rule sections (1 to 15)");
  for (const u of untagged) err("untagged-rule", `line ${u.line} is a rule bullet with no [R<n>.<n>] id: "${u.text}"`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  for (const r of rows) { if (seen.has(r.id)) err("duplicate-matrix-row", "matrix lists this rule twice", r.id); seen.add(r.id); }
  for (const id of ids) if (!byId.has(id)) err("missing-matrix-row", "rule has no row in the coverage matrix", id);
  for (const r of rows) if (!ids.includes(r.id)) err("orphan-matrix-row", "matrix row names a rule that is not in the playbook body", r.id);
  const tests = walk(join(repo, "tests")).map((p) => readFileSync(p, "utf8"));
  for (const r of rows) {
    if (!r.skills.length) err("no-owning-skill", "no owning skill listed", r.id);
    for (const s of r.skills) {
      const f = join(repo, "skills", s, "SKILL.md");
      if (!existsSync(f)) { err("skill-not-found", `skills/${s}/SKILL.md does not exist`, r.id); continue; }
      if (!new RegExp(`\\b${r.id.replace(".", "\\.")}\\b`).test(readFileSync(f, "utf8"))) err("skill-not-citing-rule", `skills/${s}/SKILL.md does not cite ${r.id}`, r.id);
    }
    if (r.status === "PROSE") {
      if (r.reason.length < MIN_PROSE_REASON) err("prose-without-reason", `a PROSE row needs a reason of at least ${MIN_PROSE_REASON} characters`, r.id);
      continue;
    }
    if (!r.gate) { err("no-gate", "status GATE but no gate named", r.id); continue; }
    const dir = join(repo, "rules", r.gate);
    const hasCode = existsSync(join(dir, "handler.ts")) || existsSync(join(dir, "HOW.py")) || existsSync(join(dir, "check.py"));
    if (!hasCode) { err("gate-not-found", `rules/${r.gate} has no handler.ts`, r.id); continue; }
    let manifest: any = null;
    try { manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")); } catch { /* reported below */ }
    if (!manifest) err("gate-manifest-missing", `rules/${r.gate}/manifest.json missing or invalid`, r.id);
    else if (!Array.isArray(manifest.playbook_rules) || !manifest.playbook_rules.includes(r.id)) err("gate-manifest-missing-rule", `rules/${r.gate}/manifest.json playbook_rules does not list ${r.id}`, r.id);
    const idRe = new RegExp(`\\b${r.id.replace(".", "\\.")}\\b`);
    if (!tests.some((t) => idRe.test(t) && t.includes(r.gate))) err("gate-no-test", `no test under tests/ mentions both ${r.id} and ${r.gate}`, r.id);
  }
  return { errors, rows, rules: ids };
}

export const BLOCK_BEGIN = "<!-- playbook-gates:begin -->";
export const BLOCK_END = "<!-- playbook-gates:end -->";

/** The generated "Playbook gates" block for one skill: ids and gates only, never rule prose. */
export function skillBlock(skill: string, rows: MatrixRow[]): string {
  const mine = rows.filter((r) => r.skills.includes(skill));
  const lines = [
    BLOCK_BEGIN,
    "## Playbook gates (generated from the playbook coverage matrix; do not edit by hand)",
    "",
    "This skill owns the playbook rules below. It cites them by id; the rule text lives only in `brand-amplification/PLAYBOOK.md`. Before the action in the Runs column (and after it where it says `post`) run the gate: `bun run \"$(ls -dv ~/.claude/plugins/cache/xos/brand-amplification/*/rules/<gate> | tail -1)/handler.ts\" '<json>'`. Exit 1 = BLOCK: do not act. Each run writes a receipt to `gate-receipts.jsonl`.",
    "",
    "| Rule | Gate | Runs |",
    "|---|---|---|",
    ...mine.map((r) => (r.status === "GATE" ? `| ${r.id} | \`${r.gate}\` | ${r.runs} |` : `| ${r.id} | prose only | ${r.reason} |`)),
    BLOCK_END,
  ];
  return lines.join("\n");
}
